// The member website: sign up / sign in with Google, account page, sign out, leave.
import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider';

import type { Env } from '../env';
import { createVerifier, fetchGoogleUser, type GoogleConfig, googleAuthorizeUrl } from '../google';
import { escape, page } from '../html';
import { skills } from '../mcp';
import {
    createSession,
    currentUser,
    deleteUser,
    endSession,
    grantUserId,
    readCookie,
    upsertUser
} from '../users';

const LOGIN_COOKIE = '__Host-nb2026-login';

export function googleConfig(env: Env): GoogleConfig {
    return {
        clientId: env.GOOGLE_CLIENT_ID,
        clientSecret: env.GOOGLE_CLIENT_SECRET,
        redirectUri: `${env.PUBLIC_URL}/callback`
    };
}

const redirect = (location: string, headers = new Headers()) => {
    headers.set('Location', location);
    return new Response(null, { status: 303, headers });
};

/** Refuses cross-site form posts (SameSite=Lax already blocks the cookie; this is a second check). */
function sameOrigin(request: Request, env: Env): boolean {
    const origin = request.headers.get('Origin');
    return origin === null || origin === new URL(env.PUBLIC_URL).origin;
}

function skillList(): string {
    return skills.entries
        .map(
            entry =>
                `<li><strong>${escape(String(entry.frontmatter.name))}</strong><br><span class="muted">${escape(String(entry.frontmatter.description))}</span></li>`
        )
        .join('');
}

async function home(request: Request, env: Env): Promise<Response> {
    if (await currentUser(env.DB, request)) return redirect('/account');
    return page(
        'nb2026',
        `<h1>AI アシスタントで使えるスキルを配信します</h1>
<p>nb2026 は、ChatGPT や Claude などの AI アシスタントに <a href="https://modelcontextprotocol.io/extensions/skills/overview">Agent Skills</a> を届ける MCP サーバーです。Google アカウントで登録すると、自分の AI アシスタントから接続できるようになります。</p>
<p><a class="btn" href="/login">Google で登録 / ログイン</a></p>
<h2>配信中のスキル</h2>
<ul class="skills">${skillList()}</ul>`
    );
}

async function login(env: Env): Promise<Response> {
    const state = createVerifier();
    const verifier = createVerifier();
    const headers = new Headers();
    headers.append('Set-Cookie', `${LOGIN_COOKIE}=${state}.${verifier}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=600`);
    headers.set('Location', await googleAuthorizeUrl(googleConfig(env), state, verifier));
    return new Response(null, { status: 302, headers });
}

/** True when this /callback belongs to a website sign-in (not an MCP authorization). */
export function isSiteCallback(request: Request): boolean {
    const cookie = readCookie(request, LOGIN_COOKIE);
    const state = new URL(request.url).searchParams.get('state');
    return !!cookie && !!state && cookie.split('.')[0] === state;
}

export async function siteCallback(request: Request, env: Env): Promise<Response> {
    const verifier = readCookie(request, LOGIN_COOKIE)!.split('.')[1] ?? '';
    const headers = new Headers();
    headers.append('Set-Cookie', `${LOGIN_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`);
    const code = new URL(request.url).searchParams.get('code');
    if (!code) return redirect('/', headers); // cancelled at Google

    const google = await fetchGoogleUser(googleConfig(env), code, verifier);
    if (!google.emailVerified) {
        return page('登録できません', '<h1>登録できません</h1><p>メールアドレスが確認済みの Google アカウントでお試しください。</p>', {
            status: 403,
            headers
        });
    }
    const user = await upsertUser(env.DB, google.sub, google.email);
    if (user.status !== 'active') {
        return page('利用停止中', '<h1>このアカウントは利用停止中です</h1>', { status: 403, headers });
    }
    headers.append('Set-Cookie', await createSession(env.DB, google.sub));
    return redirect('/account', headers);
}

async function account(request: Request, env: Env): Promise<Response> {
    const user = await currentUser(env.DB, request);
    if (!user) return redirect('/');
    const mcpUrl = `${env.PUBLIC_URL}/mcp`;
    return page(
        'アカウント',
        `<h1>登録済みです</h1>
<p class="muted">${escape(user.email)} でログインしています。</p>
<div class="card"><strong>MCP サーバーの URL</strong><br><code>${escape(mcpUrl)}</code></div>
<h2>ChatGPT から接続する</h2>
<ol>
<li><a href="https://chatgpt.com/plugins">chatgpt.com/plugins</a> で「+」→「Add custom MCP server」を選ぶ</li>
<li>URL に上の MCP サーバーの URL を入れ、認証は OAuth を選ぶ</li>
<li>表示される画面で許可し、<strong>このアカウントと同じ Google アカウント</strong>でサインインする</li>
</ol>
<h2>Claude Code から接続する</h2>
<div class="card"><code>claude mcp add --transport http nb2026 ${escape(mcpUrl)}</code></div>
<p>追加後、Claude Code の <code>/mcp</code> から nb2026 を選んで認証します。</p>
<h2>配信中のスキル</h2>
<ul class="skills">${skillList()}</ul>
<h2>退会</h2>
<p class="muted">登録情報を削除し、AI アシスタントに許可した接続もすべて取り消します。</p>
<form method="post" action="/account/delete" onsubmit="return confirm('退会しますか？接続中の AI アシスタントからも使えなくなります。')">
<button class="btn danger">退会する</button></form>`,
        { signedIn: true }
    );
}

/** Revokes every OAuth grant a member gave to MCP clients. */
export async function revokeAllGrants(oauth: OAuthHelpers, googleSub: string): Promise<void> {
    const userId = grantUserId(googleSub);
    let cursor: string | undefined;
    do {
        const result = await oauth.listUserGrants(userId, { cursor });
        for (const grant of result.items) await oauth.revokeGrant(grant.id, userId);
        cursor = result.cursor;
    } while (cursor);
}

async function leave(request: Request, env: Env): Promise<Response> {
    const user = await currentUser(env.DB, request);
    if (!user) return redirect('/');
    await revokeAllGrants(env.OAUTH_PROVIDER, user.google_sub);
    await deleteUser(env.DB, user.google_sub);
    const headers = new Headers();
    headers.append('Set-Cookie', await endSession(env.DB, request));
    return page('退会しました', '<h1>退会しました</h1><p>登録情報と接続の許可を削除しました。</p><p><a href="/">トップへ</a></p>', {
        headers
    });
}

function privacy(): Response {
    return page(
        'プライバシー',
        `<h1>取り扱う情報</h1>
<p>nb2026 は、Google アカウントでの登録時に次の情報を保存します。</p>
<ul>
<li>Google アカウントの識別子（sub）とメールアドレス</li>
<li>登録日時と最終ログイン日時</li>
<li>ログイン状態を保つためのセッション（トークンはハッシュ化して保存）</li>
<li>AI アシスタントに許可した接続の記録（トークンはハッシュ化して保存）</li>
</ul>
<p>これらは本人確認と MCP サーバーへの接続の許可にだけ使います。退会するとすべて削除されます。</p>`
    );
}

/** Website routes. Returns null when the path is not a website page. */
export async function siteRoute(request: Request, env: Env): Promise<Response | null> {
    const { pathname } = new URL(request.url);
    const { method } = request;
    if (method === 'POST' && !sameOrigin(request, env)) return new Response('Forbidden', { status: 403 });

    if (pathname === '/' && method === 'GET') return home(request, env);
    if (pathname === '/login' && method === 'GET') return login(env);
    if (pathname === '/account' && method === 'GET') return account(request, env);
    if (pathname === '/account/delete' && method === 'POST') return leave(request, env);
    if (pathname === '/privacy' && method === 'GET') return privacy();
    if (pathname === '/logout' && method === 'POST') {
        const headers = new Headers();
        headers.append('Set-Cookie', await endSession(env.DB, request));
        return redirect('/', headers);
    }
    return null;
}
