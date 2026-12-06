// Unprotected routes: the MCP consent page at /authorize, Google's /callback, and the website.
// MCP flow: consent (per MCP client) -> Google sign-in -> must be an active member -> grant.
import {
    AuthorizationError,
    authorizationErrorRedirect,
    CimdFetchError,
    type ConsentDescription
} from '@cloudflare/workers-oauth-provider';

import type { AuthProps, Env } from './env';
import { createVerifier, fetchGoogleUser, googleAuthorizeUrl } from './google';
import { escape, page } from './html';
import { googleConfig, isSiteCallback, siteCallback, siteRoute } from './site/site';
import { grantUserId, isActiveMember } from './users';

function consentPage(details: ConsentDescription, handle: string, headers: Headers): Response {
    const name = escape(details.clientName);
    const origin = details.clientDomain
        ? `発行元: <strong>${escape(details.clientDomain)}</strong>`
        : 'このアプリは自己登録されたもので、名前は検証されていません。';
    const scopes = details.scope.map(scope => `<input type="hidden" name="scope" value="${escape(scope)}">`).join('');
    return page(
        `${details.clientName} を許可しますか`,
        `<h1>${name} に nb2026 のスキルとプロフィールへのアクセスを許可しますか？</h1>
<div class="card">${origin}<br>アクセス権の送り先: <strong>${escape(details.redirectHost)}</strong></div>
${details.redirectIsLoopback ? '<p class="warn"><strong>このコンピューター上のアプリに送られます。</strong>自分でサインインを始めた場合だけ続けてください。</p>' : ''}
<p>許可すると、このアプリはスキルを読み、あなたのプロフィールを読み書きできるようになります（プロフィールの読み書きは、プロフィールページでいつでもオフにできます）。続けて Google でサインインします。nb2026 に登録済みの Google アカウントだけが使えます。</p>
<form method="post">
<input type="hidden" name="handle" value="${escape(handle)}">${scopes}
<button class="btn" name="decision" value="approve">許可して Google でサインイン</button>
<button class="btn secondary" name="decision" value="deny">拒否</button>
</form>`,
        { headers }
    );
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

async function mcpCallback(request: Request, env: Env): Promise<Response> {
    const oauth = env.OAUTH_PROVIDER;
    const { request: original, data, headers } = await oauth.finishUpstream<{ verifier: string }>(request);
    const params = new URL(request.url).searchParams;
    const code = params.get('code');
    if (params.get('error') || !code) {
        headers.set('Location', authorizationErrorRedirect(original, 'access_denied'));
        return new Response(null, { status: 302, headers });
    }

    const user = await fetchGoogleUser(googleConfig(env), code, data.verifier);
    if (!user.emailVerified || !(await isActiveMember(env.DB, user.sub))) {
        // The person is in the browser: tell them how to register instead of a bare error at the client.
        return page(
            '登録が必要です',
            `<h1>この Google アカウントは nb2026 に登録されていません</h1>
<p>${escape(user.email)} でサインインしました。MCP に接続するには、先に nb2026 に登録してください。</p>
<p><a class="btn" href="/">nb2026 に登録する</a></p>
<p class="muted">登録したら、接続元のアプリ（ChatGPT など）からもう一度接続してください。</p>`,
            { status: 403, headers }
        );
    }

    const props: AuthProps = { sub: user.sub, email: user.email };
    const { redirectTo } = await oauth.completeAuthorization({
        request: original,
        userId: grantUserId(user.sub),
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
            if (pathname === '/callback' && request.method === 'GET') {
                return isSiteCallback(request) ? await siteCallback(request, env) : await mcpCallback(request, env);
            }
        } catch (error) {
            if (error instanceof AuthorizationError && error.redirectTo) return Response.redirect(error.redirectTo, 302);
            if (error instanceof CimdFetchError) console.warn(`CIMD fetch failed: ${error.reason} ${error.detail ?? ''}`);
            if (error instanceof AuthorizationError || error instanceof CimdFetchError) {
                const message =
                    error instanceof AuthorizationError ? error.description : 'このアプリの情報を確認できませんでした。';
                return page(
                    'エラー',
                    `<h1>サインインを続けられません</h1><p>${escape(message ?? '')}</p><p>接続元のアプリからやり直してください。</p>`,
                    { status: 400 }
                );
            }
            throw error;
        }
        return (await siteRoute(request, env)) ?? new Response('Not found', { status: 404 });
    }
};
