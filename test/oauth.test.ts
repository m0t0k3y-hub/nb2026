import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Env } from '../src/env';
import worker from '../src/index';
import { findUser } from '../src/users';
import { memoryD1 } from './memory-d1';
import { memoryKV } from './memory-kv';

const ORIGIN = 'https://nb2026.example.com';
const RESOURCE = `${ORIGIN}/mcp`;
const CLIENT_REDIRECT = 'https://client.example.com/callback';
const MCP_HEADERS = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };

let env: Env;
/** The Google account the stubbed Google signs in as. */
let google: { sub: string; email: string; email_verified: boolean };

const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
const call = (input: string, init?: RequestInit) =>
    worker.fetch(new Request(new URL(input, ORIGIN), init) as Request<unknown, IncomingRequestCfProperties>, env, ctx);

async function s256(verifier: string) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    return btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Collects Set-Cookie values into one Cookie header, as a browser would (later values win). */
function cookies(...responses: Response[]) {
    const jar = new Map<string, string>();
    for (const r of responses) {
        for (const c of r.headers.getSetCookie()) {
            const [pair] = c.split(';');
            const [name, ...value] = pair!.split('=');
            if (/Max-Age=0/.test(c)) jar.delete(name!);
            else jar.set(name!, value.join('='));
        }
    }
    return [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
}

beforeEach(() => {
    env = {
        OAUTH_KV: memoryKV(),
        DB: memoryD1(),
        PUBLIC_URL: ORIGIN,
        GOOGLE_CLIENT_ID: 'google-client',
        GOOGLE_CLIENT_SECRET: 'google-secret'
    } as Env;
    google = { sub: '1001', email: 'member@example.com', email_verified: true };
    // workerd exposes compatibility flags here; wrangler.jsonc sets this one, which CIMD needs.
    vi.stubGlobal('Cloudflare', { compatibilityFlags: { global_fetch_strictly_public: true } });
    // Stand in for Google's token and userinfo endpoints.
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'google-at' });
        if (url === 'https://openidconnect.googleapis.com/v1/userinfo') return Response.json(google);
        return realFetch(input, init);
    });
});

afterEach(() => vi.unstubAllGlobals());

/** Signs up (or in) on the website with the current Google account; returns the session cookie header. */
async function signUp(): Promise<string> {
    const login = await call('/login');
    expect(login.status).toBe(302);
    const state = new URL(login.headers.get('Location')!).searchParams.get('state')!;
    const back = await call(`/callback?code=site-code&state=${state}`, { headers: { Cookie: cookies(login) } });
    expect(back.status).toBe(303);
    expect(back.headers.get('Location')).toBe('/account');
    return cookies(login, back);
}

describe('OAuth discovery', () => {
    it('challenges unauthenticated MCP requests with the resource metadata URL', async () => {
        const response = await call('/mcp', { method: 'POST', body: '{}' });
        expect(response.status).toBe(401);
        const challenge = response.headers.get('WWW-Authenticate')!;
        expect(challenge).toContain(`resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`);
        expect(challenge).toContain('scope="skills:read"');
    });

    it('publishes protected resource metadata (RFC 9728)', async () => {
        const metadata = (await (await call('/.well-known/oauth-protected-resource/mcp')).json()) as Record<string, unknown>;
        expect(metadata.resource).toBe(RESOURCE);
        expect(metadata.authorization_servers).toEqual([ORIGIN]);
    });

    it('publishes authorization server metadata with what ChatGPT requires', async () => {
        const metadata = (await (await call('/.well-known/oauth-authorization-server')).json()) as Record<string, unknown>;
        expect(metadata.issuer).toBe(ORIGIN);
        expect(metadata.code_challenge_methods_supported).toContain('S256');
        expect(metadata.authorization_response_iss_parameter_supported).toBe(true);
        expect(metadata.client_id_metadata_document_supported).toBe(true);
        expect(metadata.registration_endpoint).toBe(`${ORIGIN}/oauth/register`);
    });
});

describe('member website', () => {
    it('shows the landing page with the skills to signed-out visitors', async () => {
        const response = await call('/');
        expect(response.status).toBe(200);
        const html = await response.text();
        expect(html).toContain('href="/login"');
        expect(html).toContain('github-flow');
    });

    it('signs up with Google, stores the member and shows the account page', async () => {
        const session = await signUp();
        const user = await findUser(env.DB, '1001');
        expect(user).toMatchObject({ email: 'member@example.com', status: 'active' });

        const account = await call('/account', { headers: { Cookie: session } });
        expect(account.status).toBe(200);
        const html = await account.text();
        expect(html).toContain('member@example.com');
        expect(html).toContain(`${ORIGIN}/mcp`);
    });

    it('does not register an unverified Google email', async () => {
        google.email_verified = false;
        const login = await call('/login');
        const state = new URL(login.headers.get('Location')!).searchParams.get('state')!;
        const back = await call(`/callback?code=c&state=${state}`, { headers: { Cookie: cookies(login) } });
        expect(back.status).toBe(403);
        expect(await findUser(env.DB, '1001')).toBeNull();
    });

    it('serves the terms of service and links it from every page', async () => {
        const terms = await call('/terms');
        expect(terms.status).toBe(200);
        expect(await terms.text()).toContain('<h1>利用規約</h1>');
        const home = await (await call('/')).text();
        expect(home).toContain('href="/terms"');
        expect(home).toContain('同意したものとみなします');
        expect(await (await call('/privacy')).text()).toContain('href="/terms"');
    });

    it('sends signed-out visitors from /account to the landing page', async () => {
        const response = await call('/account');
        expect(response.status).toBe(303);
        expect(response.headers.get('Location')).toBe('/');
    });

    it('logs out', async () => {
        const session = await signUp();
        const out = await call('/logout', { method: 'POST', headers: { Cookie: session, Origin: ORIGIN } });
        expect(out.status).toBe(303);
        const account = await call('/account', { headers: { Cookie: session } });
        expect(account.status).toBe(303);
    });

    it('refuses cross-site form posts', async () => {
        const session = await signUp();
        const response = await call('/account/delete', { method: 'POST', headers: { Cookie: session, Origin: 'https://evil.example' } });
        expect(response.status).toBe(403);
        expect(await findUser(env.DB, '1001')).not.toBeNull();
    });
});

/** Runs an MCP client's authorization up to the Google callback. */
async function authorizeMcp() {
    const registration = await call('/oauth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_name: 'Test Client', redirect_uris: [CLIENT_REDIRECT], token_endpoint_auth_method: 'none' })
    });
    expect(registration.status).toBe(201);
    const { client_id } = (await registration.json()) as { client_id: string };

    const verifier = 'v'.repeat(64);
    const authorize = new URL('/authorize', ORIGIN);
    authorize.search = new URLSearchParams({
        response_type: 'code',
        client_id,
        redirect_uri: CLIENT_REDIRECT,
        scope: 'skills:read',
        state: 'client-state',
        code_challenge: await s256(verifier),
        code_challenge_method: 'S256',
        resource: RESOURCE
    }).toString();

    const consent = await call(authorize.toString());
    expect(consent.status).toBe(200);
    const html = await consent.text();
    expect(html).toContain('Test Client');
    const handle = /name="handle" value="([^"]+)"/.exec(html)![1]!;

    const approve = await call('/authorize', {
        method: 'POST',
        headers: { Cookie: cookies(consent), 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ handle, decision: 'approve', scope: 'skills:read' })
    });
    expect(approve.status).toBe(302);
    const googleUrl = new URL(approve.headers.get('Location')!);
    expect(googleUrl.origin + googleUrl.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(googleUrl.searchParams.get('redirect_uri')).toBe(`${ORIGIN}/callback`);

    const back = await call(`/callback?code=google-code&state=${googleUrl.searchParams.get('state')}`, {
        headers: { Cookie: cookies(consent, approve) }
    });
    return { back, client_id, verifier };
}

/** Completes authorization for a member and returns an access token. */
async function mcpToken(): Promise<string> {
    const { back, client_id, verifier } = await authorizeMcp();
    expect(back.status).toBe(302);
    const location = new URL(back.headers.get('Location')!);
    expect(location.origin + location.pathname).toBe(CLIENT_REDIRECT);
    expect(location.searchParams.get('state')).toBe('client-state');
    expect(location.searchParams.get('iss')).toBe(ORIGIN);

    const token = await call('/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
            grant_type: 'authorization_code',
            code: location.searchParams.get('code')!,
            client_id,
            redirect_uri: CLIENT_REDIRECT,
            code_verifier: verifier,
            resource: RESOURCE
        })
    });
    expect(token.status).toBe(200);
    return ((await token.json()) as { access_token: string }).access_token;
}

const listSkills = (token: string) =>
    call('/mcp', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, ...MCP_HEADERS },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'skills/list', params: {} })
    });

describe('MCP authorization for members', () => {
    it('lets a registered member connect and use MCP', async () => {
        await signUp();
        const response = await listSkills(await mcpToken());
        expect(response.status).toBe(200);
        expect(await response.text()).toContain('skill://github-flow/SKILL.md');
    });

    it('shows a "register first" page to a Google account that is not a member', async () => {
        const { back } = await authorizeMcp();
        expect(back.status).toBe(403);
        const html = await back.text();
        expect(html).toContain('登録されていません');
        expect(html).toContain('href="/"');
    });

    it('cuts off MCP at once when a member is suspended', async () => {
        await signUp();
        const token = await mcpToken();
        await env.DB.prepare("UPDATE users SET status = 'suspended' WHERE google_sub = ?").bind('1001').run();
        expect((await listSkills(token)).status).toBe(401);
    });

    it('deletes the member and revokes their MCP grants when they leave', async () => {
        const session = await signUp();
        const token = await mcpToken();
        expect((await listSkills(token)).status).toBe(200);

        const leave = await call('/account/delete', { method: 'POST', headers: { Cookie: session, Origin: ORIGIN } });
        expect(leave.status).toBe(200);
        expect(await findUser(env.DB, '1001')).toBeNull();
        expect((await listSkills(token)).status).toBe(401);

        // Signing up again must not bring the old grant back: it was revoked, not just blocked.
        await signUp();
        expect((await listSkills(token)).status).toBe(401);
    });

    it('rejects a made-up bearer token', async () => {
        const response = await call('/mcp', { method: 'POST', headers: { Authorization: 'Bearer nope' }, body: '{}' });
        expect(response.status).toBe(401);
    });
});
