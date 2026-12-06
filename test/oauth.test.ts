import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Env } from '../src/env';
import worker from '../src/index';
import { memoryKV } from './memory-kv';

const ORIGIN = 'https://nb2026.example.com';
const RESOURCE = `${ORIGIN}/mcp`;
const CLIENT_REDIRECT = 'https://client.example.com/callback';

let env: Env;
let googleEmail: string;

const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
const call = (input: string, init?: RequestInit) =>
    worker.fetch(new Request(new URL(input, ORIGIN), init) as Request<unknown, IncomingRequestCfProperties>, env, ctx);

async function s256(verifier: string) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    return btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Collects Set-Cookie values into one Cookie header, as a browser would. */
function cookies(...responses: Response[]) {
    return responses
        .flatMap(r => r.headers.getSetCookie())
        .map(c => c.split(';')[0])
        .join('; ');
}

beforeEach(() => {
    env = {
        OAUTH_KV: memoryKV(),
        PUBLIC_URL: ORIGIN,
        GOOGLE_CLIENT_ID: 'google-client',
        GOOGLE_CLIENT_SECRET: 'google-secret',
        ALLOWED_EMAILS: 'allowed@example.com, other@example.com'
    } as Env;
    googleEmail = 'allowed@example.com';
    // workerd exposes compatibility flags here; wrangler.jsonc sets this one, which CIMD needs.
    vi.stubGlobal('Cloudflare', { compatibilityFlags: { global_fetch_strictly_public: true } });
    // Stand in for Google's token and userinfo endpoints.
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'google-at' });
        if (url === 'https://openidconnect.googleapis.com/v1/userinfo')
            return Response.json({ sub: '123', email: googleEmail, email_verified: true });
        return realFetch(input, init);
    });
});

afterEach(() => vi.unstubAllGlobals());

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

async function runFlow() {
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
    const google = new URL(approve.headers.get('Location')!);
    expect(google.origin + google.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(google.searchParams.get('redirect_uri')).toBe(`${ORIGIN}/callback`);
    expect(google.searchParams.get('code_challenge_method')).toBe('S256');

    const back = await call(`/callback?code=google-code&state=${google.searchParams.get('state')}`, {
        headers: { Cookie: cookies(consent, approve) }
    });
    expect(back.status).toBe(302);
    return { location: new URL(back.headers.get('Location')!), client_id, verifier };
}

describe('authorization flow', () => {
    it('signs in an allowed Google account and serves MCP with the issued token', async () => {
        const { location, client_id, verifier } = await runFlow();
        expect(location.origin + location.pathname).toBe(CLIENT_REDIRECT);
        expect(location.searchParams.get('state')).toBe('client-state');
        expect(location.searchParams.get('iss')).toBe(ORIGIN);
        const code = location.searchParams.get('code')!;

        const token = await call('/oauth/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
                grant_type: 'authorization_code',
                code,
                client_id,
                redirect_uri: CLIENT_REDIRECT,
                code_verifier: verifier,
                resource: RESOURCE
            })
        });
        expect(token.status).toBe(200);
        const { access_token } = (await token.json()) as { access_token: string };

        const list = await call('/mcp', {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${access_token}`,
                'Content-Type': 'application/json',
                Accept: 'application/json, text/event-stream'
            },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'skills/list', params: {} })
        });
        expect(list.status).toBe(200);
        expect(await list.text()).toContain('skill://github-flow/SKILL.md');
    });

    it('refuses a Google account that is not on the allowlist', async () => {
        googleEmail = 'stranger@example.com';
        const { location } = await runFlow();
        expect(location.origin + location.pathname).toBe(CLIENT_REDIRECT);
        expect(location.searchParams.get('error')).toBe('access_denied');
        expect(location.searchParams.get('code')).toBeNull();
    });

    it('rejects a made-up bearer token', async () => {
        const response = await call('/mcp', { method: 'POST', headers: { Authorization: 'Bearer nope' }, body: '{}' });
        expect(response.status).toBe(401);
    });
});
