// The member website: sign up / sign in with Google, account page, sign out, leave.
import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider';

import type { Env } from '../env';
import { createVerifier, fetchGoogleUser, type GoogleConfig, googleAuthorizeUrl } from '../google';
import { escape, page } from '../html';
import { adminRoute } from './admin';
import { profileRoute } from './profile';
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
<p class="muted note">登録すると、<a href="/terms">利用規約</a>と<a href="/privacy">プライバシー</a>に同意したものとみなします。</p>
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
<div class="card"><strong>プロフィール</strong><br>呼び方や、相談の前に知っておいてほしいことを書いておくと、スキルを使うときに AI アシスタントが読み込みます。会話の中で AI アシスタントに更新を頼むこともできます。<br><a href="/profile">プロフィールを編集する</a></div>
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
        { signedIn: true, admin: user.role === 'admin' }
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

function terms(): Response {
    return page(
        '利用規約',
        `<div class="terms">
<h1>利用規約</h1>
<p>この利用規約（以下「本規約」）は、nb2026（以下「本サービス」）の利用条件を定めるものです。本サービスに登録した方（以下「会員」）は、本規約に同意したうえで本サービスを利用するものとします。</p>

<h2>第1条（本サービスの内容）</h2>
<p>本サービスは、会員が自身の AI アシスタント（ChatGPT、Claude など）から MCP（Model Context Protocol）で接続し、本サービスが配信する Agent Skills（以下「スキル」）を利用できるようにするものです。</p>

<h2>第2条（登録）</h2>
<ol>
<li>登録には、メールアドレスが確認済みの Google アカウントが必要です。</li>
<li>運営者は、登録の申請者が本規約に違反するおそれがあると判断した場合、登録を認めないことがあります。</li>
</ol>

<h2>第3条（アカウントの管理）</h2>
<ol>
<li>会員は、自身の Google アカウントと、本サービスへの接続を許可した AI アシスタントを自らの責任で管理するものとします。</li>
<li>会員のアカウントや許可した接続を通じて行われた利用は、その会員による利用とみなします。</li>
</ol>

<h2>第4条（スキルの利用）</h2>
<ol>
<li>会員は、スキルを自身の AI アシスタントで利用する目的に限り、スキルを利用できます。</li>
<li>スキルの著作権その他の権利は、運営者または正当な権利者に帰属します。会員は、運営者の事前の許可なく、スキルの全部または一部を複製・再配布・公開・販売してはなりません。</li>
<li>スキルの中には、実在の人物の考え方や話し方をもとにしたものがあります。それらは本人による発言や応答ではありません。AI アシスタントの応答を本人のものとして扱ったり、本人になりすましたりしてはなりません。</li>
</ol>

<h2>第5条（AI アシスタントの応答）</h2>
<p>スキルを使った応答は、会員が利用する AI アシスタントが生成するものです。運営者は、その内容の正確性・完全性・有用性を保証しません。健康・法律・金銭など重要な判断は、必要に応じて専門家に相談してください。</p>

<h2>第6条（禁止事項）</h2>
<p>会員は、次の行為をしてはなりません。</p>
<ol>
<li>法令または公序良俗に違反する行為</li>
<li>本サービスのサーバーやネットワークに過度な負荷をかける行為、不正にアクセスしようとする行為</li>
<li>自身以外の人のために本サービスへの接続を代行する行為、アカウントや接続を第三者に利用させる行為</li>
<li>第4条に反するスキルの利用</li>
<li>他人の権利や利益を侵害する行為</li>
<li>その他、運営者が不適切と判断する行為</li>
</ol>

<h2>第7条（利用停止）</h2>
<p>運営者は、会員が本規約に違反した場合、または違反のおそれがあると判断した場合、事前の通知なく、その会員の利用を停止し、または登録を削除できます。</p>

<h2>第8条（退会）</h2>
<p>会員は、アカウントページからいつでも退会できます。退会すると、登録情報と、AI アシスタントに許可した接続はすべて削除されます。</p>

<h2>第9条（本サービスの変更・中断・終了）</h2>
<p>運営者は、事前の通知なく、本サービスの内容（配信するスキルを含む）を変更し、または本サービスの提供を中断・終了できます。</p>

<h2>第10条（免責）</h2>
<ol>
<li>本サービスは現状のまま提供され、運営者は、本サービスが会員の特定の目的に適合すること、継続して利用できること、不具合がないことを保証しません。</li>
<li>運営者は、本サービスの利用または利用できなかったことにより会員に生じた損害について、運営者の故意または重大な過失による場合を除き、責任を負いません。</li>
</ol>

<h2>第11条（個人情報）</h2>
<p>運営者は、会員の情報を<a href="/privacy">プライバシー</a>のページに定めるとおりに取り扱います。</p>

<h2>第12条（規約の変更）</h2>
<p>運営者は、必要と判断した場合、本規約を変更できます。変更後の規約は、本ページに掲載した時点から効力を生じます。変更後に本サービスを利用した会員は、変更後の規約に同意したものとみなします。</p>

<h2>第13条（準拠法・管轄）</h2>
<p>本規約は日本法に準拠します。本サービスに関して紛争が生じた場合、運営者の所在地を管轄する裁判所を第一審の専属的合意管轄裁判所とします。</p>

<p class="muted">2026年12月7日 制定</p>
</div>`
    );
}

function privacy(): Response {
    return page(
        'プライバシー',
        `<h1>取り扱う情報</h1>
<p>nb2026 は、Google アカウントでの登録時に次の情報を保存します。</p>
<ul>
<li>Google アカウントの識別子（sub）とメールアドレス</li>
<li>プロフィールに書いた内容（呼んでほしい名前、性別（任意）、仕事・立場、好きなこと、知っておいてほしいこと）</li>
<li>登録日時と最終ログイン日時</li>
<li>ログイン状態を保つためのセッション（トークンはハッシュ化して保存）</li>
<li>AI アシスタントに許可した接続の記録（トークンはハッシュ化して保存）</li>
</ul>
<p>これらは本人確認、MCP サーバーへの接続の許可、スキルでの利用にだけ使います。退会するとすべて削除されます。</p>
<p>プロフィールは、「AI アシスタントにプロフィールを読み書きさせる」がオンのとき、会員が接続を許可した AI アシスタント（ChatGPT、Claude など）がスキルを使う際に読み込み、会員が頼んだときに更新します。送られた内容は、その AI サービスの規約に従って扱われます。</p>`
    );
}

/** Website routes. Returns null when the path is not a website page. */
export async function siteRoute(request: Request, env: Env): Promise<Response | null> {
    const { pathname } = new URL(request.url);
    const { method } = request;
    if (method === 'POST' && !sameOrigin(request, env)) return new Response('Forbidden', { status: 403 });

    const admin = await adminRoute(request, env);
    if (admin) return admin;
    const profile = await profileRoute(request, env);
    if (profile) return profile;

    if (pathname === '/' && method === 'GET') return home(request, env);
    if (pathname === '/login' && method === 'GET') return login(env);
    if (pathname === '/account' && method === 'GET') return account(request, env);
    if (pathname === '/account/delete' && method === 'POST') return leave(request, env);
    if (pathname === '/privacy' && method === 'GET') return privacy();
    if (pathname === '/terms' && method === 'GET') return terms();
    if (pathname === '/logout' && method === 'POST') {
        const headers = new Headers();
        headers.append('Set-Cookie', await endSession(env.DB, request));
        return redirect('/', headers);
    }
    return null;
}
