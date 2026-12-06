// Shared harness: the Worker with in-memory KV/D1, a stubbed Google, and browser-like cookies.
import { expect, vi } from 'vitest';

import type { Env } from '../src/env';
import worker from '../src/index';
import { memoryD1 } from './memory-d1';
import { memoryKV } from './memory-kv';

export const ORIGIN = 'https://nb2026.example.com';
const RESOURCE = `${ORIGIN}/mcp`;
const CLIENT_REDIRECT = 'https://client.example.com/callback';

export interface Harness {
    env: Env;
    call: (input: string, init?: RequestInit) => Promise<Response>;
    /** Signs up or in on the website as this Google account; returns the Cookie header. */
    signUpAs: (sub: string, email: string) => Promise<string>;
    /** Authorizes an MCP client as this Google account; returns an access token. */
    mcpTokenAs: (sub: string, email: string) => Promise<string>;
    /** Calls an MCP tool with a token and returns the JSON-RPC result. */
    callTool: (token: string, name: string, args?: Record<string, unknown>) => Promise<any>;
}

export function cookies(...responses: Response[]) {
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

async function s256(verifier: string) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    return btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function createHarness(): Harness {
    const env = { OAUTH_KV: memoryKV(), DB: memoryD1(), PUBLIC_URL: ORIGIN, GOOGLE_CLIENT_ID: 'g', GOOGLE_CLIENT_SECRET: 's' } as Env;
    let google = { sub: '', email: '', email_verified: true };
    vi.stubGlobal('Cloudflare', { compatibilityFlags: { global_fetch_strictly_public: true } });
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'at' });
        if (url === 'https://openidconnect.googleapis.com/v1/userinfo') return Response.json(google);
        return realFetch(input, init);
    });

    const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
    const call = async (input: string, init?: RequestInit) =>
        worker.fetch(new Request(new URL(input, ORIGIN), init) as Request<unknown, IncomingRequestCfProperties>, env, ctx);

    async function signUpAs(sub: string, email: string) {
        google = { sub, email, email_verified: true };
        const login = await call('/login');
        const state = new URL(login.headers.get('Location')!).searchParams.get('state')!;
        const back = await call(`/callback?code=c&state=${state}`, { headers: { Cookie: cookies(login) } });
        expect(back.status).toBe(303);
        return cookies(login, back);
    }

    async function mcpTokenAs(sub: string, email: string) {
        google = { sub, email, email_verified: true };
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
        expect(back.status).toBe(302);
        const code = new URL(back.headers.get('Location')!).searchParams.get('code')!;
        const token = await call('/oauth/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id, redirect_uri: CLIENT_REDIRECT, code_verifier: verifier, resource: RESOURCE })
        });
        return ((await token.json()) as { access_token: string }).access_token;
    }

    async function callTool(token: string, name: string, args: Record<string, unknown> = {}) {
        const response = await call('/mcp', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
        });
        expect(response.status).toBe(200);
        const data = (await response.text()).split('\n').find(line => line.startsWith('data: '))!;
        return JSON.parse(data.slice(6)).result;
    }

    return { env, call, signUpAs, mcpTokenAs, callTool };
}
