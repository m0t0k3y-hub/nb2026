import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Env } from '../src/env';
import worker from '../src/index';
import { findUser } from '../src/users';
import { memoryD1 } from './memory-d1';
import { memoryKV } from './memory-kv';

const ORIGIN = 'https://nb2026.example.com';
const RESOURCE = `${ORIGIN}/mcp`;
const CLIENT_REDIRECT = 'https://client.example.com/callback';

let env: Env;
let google: { sub: string; email: string; email_verified: boolean };

const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
const call = (input: string, init?: RequestInit) =>
    worker.fetch(new Request(new URL(input, ORIGIN), init) as Request<unknown, IncomingRequestCfProperties>, env, ctx);

function cookies(...responses: Response[]) {
    const jar = new Map<string, string>();
    for (const r of responses) {
        for (const c of r.headers.getSetCookie()) {
            const [name, ...value] = c.split(';')[0]!.split('=');
            if (/Max-Age=0/.test(c)) jar.delete(name!);
            else jar.set(name!, value.join('='));
        }
    }
    return [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
}

async function signUpAs(sub: string, email: string): Promise<string> {
    google = { sub, email, email_verified: true };
    const login = await call('/login');
    const state = new URL(login.headers.get('Location')!).searchParams.get('state')!;
    const back = await call(`/callback?code=c&state=${state}`, { headers: { Cookie: cookies(login) } });
    expect(back.status).toBe(303);
    return cookies(login, back);
}

async function s256(verifier: string) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    return btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Authorizes an MCP client as the current Google account and returns an access token. */
async function mcpToken(): Promise<string> {
    const reg = await call('/oauth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_name: 'C', redirect_uris: [CLIENT_REDIRECT], token_endpoint_auth_method: 'none' })
    });
    const { client_id } = (await reg.json()) as { client_id: string };
    const verifier = 'v'.repeat(64);
    const authorize = new URL('/authorize', ORIGIN);
    authorize.search = new URLSearchParams({
        response_type: 'code', client_id, redirect_uri: CLIENT_REDIRECT, scope: 'skills:read', state: 's',
        code_challenge: await s256(verifier), code_challenge_method: 'S256', resource: RESOURCE
    }).toString();
    const consent = await call(authorize.toString());
    const handle = /name="handle" value="([^"]+)"/.exec(await consent.text())![1]!;
    const approve = await call('/authorize', {
        method: 'POST',
        headers: { Cookie: cookies(consent), 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ handle, decision: 'approve', scope: 'skills:read' })
    });
    const state = new URL(approve.headers.get('Location')!).searchParams.get('state');
    const back = await call(`/callback?code=g&state=${state}`, { headers: { Cookie: cookies(consent, approve) } });
    const code = new URL(back.headers.get('Location')!).searchParams.get('code')!;
    const token = await call('/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id, redirect_uri: CLIENT_REDIRECT, code_verifier: verifier, resource: RESOURCE })
    });
    return ((await token.json()) as { access_token: string }).access_token;
}

const mcpStatus = async (token: string) =>
    (
        await call('/mcp', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'skills/list', params: {} })
        })
    ).status;

const post = (path: string, session: string) => call(path, { method: 'POST', headers: { Cookie: session, Origin: ORIGIN } });

let adminSession: string;
let memberSession: string;

beforeEach(async () => {
    env = { OAUTH_KV: memoryKV(), DB: memoryD1(), PUBLIC_URL: ORIGIN, GOOGLE_CLIENT_ID: 'g', GOOGLE_CLIENT_SECRET: 's' } as Env;
    vi.stubGlobal('Cloudflare', { compatibilityFlags: { global_fetch_strictly_public: true } });
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'at' });
        if (url === 'https://openidconnect.googleapis.com/v1/userinfo') return Response.json(google);
        return realFetch(input, init);
    });
    adminSession = await signUpAs('1', 'admin@example.com');
    await env.DB.prepare("UPDATE users SET role = 'admin' WHERE google_sub = '1'").run();
    memberSession = await signUpAs('2', 'member@example.com');
});

afterEach(() => vi.unstubAllGlobals());

describe('admin page access', () => {
    it('is hidden (404) from signed-out visitors and regular members', async () => {
        expect((await call('/admin')).status).toBe(404);
        expect((await call('/admin', { headers: { Cookie: memberSession } })).status).toBe(404);
        expect((await post('/admin/users/1/suspend', memberSession)).status).toBe(404);
        expect((await findUser(env.DB, '1'))!.status).toBe('active');
    });

    it('lists members for an admin, with a nav link and search', async () => {
        const html = await (await call('/admin', { headers: { Cookie: adminSession } })).text();
        expect(html).toContain('admin@example.com');
        expect(html).toContain('member@example.com');
        expect(html).toContain('href="/admin"');

        const filtered = await (await call('/admin?q=member', { headers: { Cookie: adminSession } })).text();
        expect(filtered).toContain('member@example.com');
        expect(filtered).not.toContain('<strong>admin@example.com</strong>');
    });

    it('treats % and _ in the search literally', async () => {
        const html = await (await call('/admin?q=%25', { headers: { Cookie: adminSession } })).text();
        expect(html).toContain('該当する会員はいません');
    });

    it('shows the admin link only to admins on the account page', async () => {
        expect(await (await call('/account', { headers: { Cookie: adminSession } })).text()).toContain('href="/admin"');
        expect(await (await call('/account', { headers: { Cookie: memberSession } })).text()).not.toContain('href="/admin"');
    });
});

describe('admin actions', () => {
    it('suspends a member: MCP and the website stop working; reactivating restores MCP', async () => {
        google = { sub: '2', email: 'member@example.com', email_verified: true };
        const token = await mcpToken();
        expect(await mcpStatus(token)).toBe(200);

        const suspend = await post('/admin/users/2/suspend', adminSession);
        expect(suspend.status).toBe(303);
        expect(suspend.headers.get('Location')).toBe('/admin?done=suspended');
        expect((await findUser(env.DB, '2'))!.status).toBe('suspended');
        expect(await mcpStatus(token)).toBe(401);
        expect((await call('/account', { headers: { Cookie: memberSession } })).status).toBe(303); // signed out

        await post('/admin/users/2/activate', adminSession);
        expect((await findUser(env.DB, '2'))!.status).toBe('active');
        expect(await mcpStatus(token)).toBe(200);
    });

    it('deletes a member and revokes their MCP grants', async () => {
        google = { sub: '2', email: 'member@example.com', email_verified: true };
        const token = await mcpToken();
        await post('/admin/users/2/delete', adminSession);
        expect(await findUser(env.DB, '2')).toBeNull();
        await signUpAs('2', 'member@example.com');
        expect(await mcpStatus(token)).toBe(401);
    });

    it('promotes and demotes admins', async () => {
        await post('/admin/users/2/promote', adminSession);
        expect((await call('/admin', { headers: { Cookie: memberSession } })).status).toBe(200);
        await post('/admin/users/2/demote', adminSession);
        expect((await call('/admin', { headers: { Cookie: memberSession } })).status).toBe(404);
    });

    it('never lets an admin change their own account', async () => {
        for (const action of ['suspend', 'demote', 'delete']) {
            const response = await post(`/admin/users/1/${action}`, adminSession);
            expect(response.headers.get('Location')).toBe('/admin?done=self');
        }
        expect(await findUser(env.DB, '1')).toMatchObject({ status: 'active', role: 'admin' });
    });

    it('refuses cross-site posts', async () => {
        const response = await call('/admin/users/2/delete', { method: 'POST', headers: { Cookie: adminSession, Origin: 'https://evil.example' } });
        expect(response.status).toBe(403);
        expect(await findUser(env.DB, '2')).not.toBeNull();
    });
});
