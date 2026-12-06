// The unprotected routes: the consent page at /authorize and Google's /callback.
// Flow: consent (per MCP client) -> Google sign-in -> allowlist check -> grant.
import {
    AuthorizationError,
    authorizationErrorRedirect,
    CimdFetchError,
    type ConsentDescription
} from '@cloudflare/workers-oauth-provider';

import type { AuthProps, Env } from './env';
import { createVerifier, fetchGoogleUser, type GoogleConfig, googleAuthorizeUrl, isAllowed } from './google';

const escape = (value: string) => value.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);

function page(title: string, body: string, status = 200, headers = new Headers()): Response {
    headers.set('Content-Type', 'text/html; charset=utf-8');
    return new Response(
        `<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<style>body{font-family:system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem;line-height:1.6}
button{font-size:1rem;padding:.5rem 1.25rem;margin-right:.5rem}.warn{color:#b45309}</style>
${body}</html>`,
        { status, headers }
    );
}

function consentPage(details: ConsentDescription, handle: string, headers: Headers): Response {
    const name = escape(details.clientName);
    const origin = details.clientDomain
        ? `発行元: <strong>${escape(details.clientDomain)}</strong>`
        : 'このアプリは自己登録されたもので、名前は検証されていません。';
    const scopes = details.scope.map(scope => `<input type="hidden" name="scope" value="${escape(scope)}">`).join('');
    return page(
        `${details.clientName} を許可しますか`,
        `<h1>${name} に nb2026 のスキルへのアクセスを許可しますか？</h1>
<p>${origin}<br>アクセス権の送り先: <strong>${escape(details.redirectHost)}</strong></p>
${details.redirectIsLoopback ? '<p class="warn"><strong>このコンピューター上のアプリに送られます。</strong>自分でサインインを始めた場合だけ続けてください。</p>' : ''}
<p>許可すると Google でサインインします。許可リストにあるアカウントだけが使えます。</p>
<form method="post">
<input type="hidden" name="handle" value="${escape(handle)}">${scopes}
<button name="decision" value="approve">許可して Google でサインイン</button>
<button name="decision" value="deny">拒否</button>
</form>`,
        200,
        headers
    );
}

function googleConfig(env: Env): GoogleConfig {
    return {
        clientId: env.GOOGLE_CLIENT_ID,
        clientSecret: env.GOOGLE_CLIENT_SECRET,
        redirectUri: `${env.PUBLIC_URL}/callback`
    };
}

async function authorizeGet(request: Request, env: Env): Promise<Response> {
    const oauth = env.OAUTH_PROVIDER;
    const authRequest = await oauth.parseAuthRequest(request);
    const details = await oauth.describeConsent(authRequest); // before beginConsent: a failed lookup leaves nothing in KV
    const consent = await oauth.beginConsent(authRequest);
    return consentPage(details, consent.handle, consent.headers);
}

async function authorizePost(request: Request, env: Env): Promise<Response> {
    const oauth = env.OAUTH_PROVIDER;
    const form = await request.formData();
    const handle = String(form.get('handle') ?? '');
    if (form.get('decision') !== 'approve') {
        const denied = await oauth.denyConsent(request, handle);
        return new Response(null, { status: 302, headers: denied.headers });
    }
    const approved = await oauth.approveConsent(request, handle, { scope: form.getAll('scope').map(String) });
    const verifier = createVerifier();
    const { state, headers } = await oauth.beginUpstream(approved.request, { data: { verifier }, headers: approved.headers });
    headers.set('Location', await googleAuthorizeUrl(googleConfig(env), state, verifier));
    return new Response(null, { status: 302, headers });
}

async function callback(request: Request, env: Env): Promise<Response> {
    const oauth = env.OAUTH_PROVIDER;
    const { request: original, data, headers } = await oauth.finishUpstream<{ verifier: string }>(request);
    const params = new URL(request.url).searchParams;
    const code = params.get('code');
    if (params.get('error') || !code) {
        headers.set('Location', authorizationErrorRedirect(original, 'access_denied'));
        return new Response(null, { status: 302, headers });
    }

    const user = await fetchGoogleUser(googleConfig(env), code, data.verifier);
    if (!user.emailVerified || !isAllowed(user.email, env.ALLOWED_EMAILS ?? '')) {
        console.warn(`sign-in refused for a Google account not on the allowlist`);
        headers.set('Location', authorizationErrorRedirect(original, 'access_denied'));
        return new Response(null, { status: 302, headers });
    }

    const props: AuthProps = { email: user.email };
    const { redirectTo } = await oauth.completeAuthorization({
        request: original,
        userId: `google-${user.sub}`,
        metadata: {},
        scope: original.scope,
        props
    });
    headers.set('Location', redirectTo);
    return new Response(null, { status: 302, headers });
}

export const authHandler: ExportedHandler<Env> = {
    async fetch(request, env) {
        const { pathname } = new URL(request.url);
        try {
            if (pathname === '/authorize' && request.method === 'GET') return await authorizeGet(request, env);
            if (pathname === '/authorize' && request.method === 'POST') return await authorizePost(request, env);
            if (pathname === '/callback' && request.method === 'GET') return await callback(request, env);
        } catch (error) {
            if (error instanceof AuthorizationError && error.redirectTo) return Response.redirect(error.redirectTo, 302);
            if (error instanceof CimdFetchError) console.warn(`CIMD fetch failed: ${error.reason} ${error.detail ?? ''}`);
            if (error instanceof AuthorizationError || error instanceof CimdFetchError) {
                const message =
                    error instanceof AuthorizationError ? error.description : 'このアプリの情報を確認できませんでした。';
                return page('エラー', `<h1>サインインを続けられません</h1><p>${escape(message ?? '')}</p><p>接続元のアプリからやり直してください。</p>`, 400);
            }
            throw error;
        }
        if (pathname === '/') {
            return page('nb2026', `<h1>nb2026</h1><p>Skills over MCP サーバーです。MCP エンドポイント: <code>${escape(env.PUBLIC_URL)}/mcp</code>（OAuth 認証が必要）</p>`);
        }
        return new Response('Not found', { status: 404 });
    }
};
