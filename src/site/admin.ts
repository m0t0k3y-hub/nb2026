// /admin: member management for users with role 'admin'.
import type { Env } from '../env';
import { escape, page } from '../html';
import { currentUser, deleteUser, findUser, grantUserId, listUsers, setUserRole, setUserStatus, type User } from '../users';
import { revokeAllGrants } from './site';

const PAGE_SIZE = 50;

const FLASH: Record<string, string> = {
    suspended: '利用を停止しました。MCP への接続もすぐに使えなくなります。',
    activated: '利用を再開しました。',
    promoted: '管理者にしました。',
    demoted: '管理者から外しました。',
    deleted: '会員を削除し、許可済みの接続を取り消しました。',
    self: '自分自身は変更できません。',
    missing: 'その会員は見つかりませんでした。'
};

const formatDate = (seconds: number) =>
    new Date(seconds * 1000).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', dateStyle: 'medium', timeStyle: 'short' });

async function connectionCount(env: Env, user: User): Promise<number> {
    const result = await env.OAUTH_PROVIDER.listUserGrants(grantUserId(user.google_sub), { limit: 100 });
    return result.items.length;
}

function actionButton(sub: string, action: string, label: string, style: string, confirmText?: string): string {
    const confirm = confirmText ? ` onsubmit="return confirm('${escape(confirmText)}')"` : '';
    return `<form method="post" action="/admin/users/${encodeURIComponent(sub)}/${action}" class="inline"${confirm}><button class="btn small ${style}">${label}</button></form>`;
}

function memberCard(user: User, connections: number, self: boolean): string {
    const sub = user.google_sub;
    const status =
        user.status === 'active' ? '<span class="badge active">有効</span>' : '<span class="badge suspended">停止中</span>';
    const role = user.role === 'admin' ? '<span class="badge admin">管理者</span>' : '';
    const actions = self
        ? '<span class="meta">（自分）</span>'
        : [
              user.status === 'active'
                  ? actionButton(sub, 'suspend', '利用停止', 'secondary', `${user.email} の利用を停止しますか？`)
                  : actionButton(sub, 'activate', '利用再開', 'secondary'),
              user.role === 'admin'
                  ? actionButton(sub, 'demote', '管理者から外す', 'secondary', `${user.email} を管理者から外しますか？`)
                  : actionButton(sub, 'promote', '管理者にする', 'secondary', `${user.email} を管理者にしますか？会員管理ができるようになります。`),
              actionButton(sub, 'delete', '削除', 'danger', `${user.email} を削除しますか？許可済みの接続も取り消され、元に戻せません。`)
          ].join('');
    return `<div class="card member">
<div><strong>${escape(user.email)}</strong>${status}${role}
<div class="meta">登録 ${formatDate(user.created_at)} · 最終ログイン ${formatDate(user.last_login_at)} · MCP 接続 ${connections}</div></div>
<div class="actions">${actions}</div></div>`;
}

async function list(request: Request, env: Env, admin: User): Promise<Response> {
    const url = new URL(request.url);
    const query = (url.searchParams.get('q') ?? '').trim();
    const pageNumber = Math.max(1, Number.parseInt(url.searchParams.get('page') ?? '1', 10) || 1);
    const { users, total } = await listUsers(env.DB, { query, limit: PAGE_SIZE, offset: (pageNumber - 1) * PAGE_SIZE });
    const counts = await Promise.all(users.map(user => connectionCount(env, user)));
    const flash = FLASH[url.searchParams.get('done') ?? ''];

    const link = (p: number) => `/admin?${new URLSearchParams({ ...(query ? { q: query } : {}), page: String(p) })}`;
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const pager =
        pages > 1
            ? `<div class="pager">${pageNumber > 1 ? `<a href="${link(pageNumber - 1)}">← 前へ</a>` : '<span></span>'}<span class="muted">${pageNumber} / ${pages}</span>${pageNumber < pages ? `<a href="${link(pageNumber + 1)}">次へ →</a>` : '<span></span>'}</div>`
            : '';

    return page(
        '会員管理',
        `<h1>会員管理</h1>
${flash ? `<div class="card flash">${escape(flash)}</div>` : ''}
<form class="toolbar" method="get" action="/admin">
<input type="search" name="q" value="${escape(query)}" placeholder="メールアドレスで検索" aria-label="メールアドレスで検索">
<button class="btn secondary">検索</button></form>
<p class="muted">${query ? `「${escape(query)}」に一致する` : '全'}会員 ${total} 人</p>
${users.map((user, i) => memberCard(user, counts[i]!, user.google_sub === admin.google_sub)).join('') || '<p>該当する会員はいません。</p>'}
${pager}
<p class="muted note">利用停止中の会員は MCP に接続できず、Web サイトからもログアウトされます。再開すると、以前に許可した接続はそのまま使えます。削除すると許可済みの接続も取り消されます。</p>`,
        { signedIn: true, admin: true }
    );
}

const back = (done: string) => new Response(null, { status: 303, headers: { Location: `/admin?done=${done}` } });

async function act(env: Env, admin: User, sub: string, action: string): Promise<Response> {
    if (sub === admin.google_sub) return back('self'); // never lock yourself out
    const target = await findUser(env.DB, sub);
    if (!target) return back('missing');
    console.log(`admin action: ${action} on member ${sub}`);
    switch (action) {
        case 'suspend':
            await setUserStatus(env.DB, sub, 'suspended');
            return back('suspended');
        case 'activate':
            await setUserStatus(env.DB, sub, 'active');
            return back('activated');
        case 'promote':
            await setUserRole(env.DB, sub, 'admin');
            return back('promoted');
        case 'demote':
            await setUserRole(env.DB, sub, 'member');
            return back('demoted');
        case 'delete':
            await revokeAllGrants(env.OAUTH_PROVIDER, sub);
            await deleteUser(env.DB, sub);
            return back('deleted');
        default:
            return new Response('Not found', { status: 404 });
    }
}

/** Admin routes. Returns null when the path is not under /admin. Non-admins get a 404. */
export async function adminRoute(request: Request, env: Env): Promise<Response | null> {
    const { pathname } = new URL(request.url);
    if (pathname !== '/admin' && !pathname.startsWith('/admin/')) return null;

    const user = await currentUser(env.DB, request);
    if (!user || user.role !== 'admin') return new Response('Not found', { status: 404 });

    if (pathname === '/admin' && request.method === 'GET') return list(request, env, user);
    const match = /^\/admin\/users\/([^/]+)\/([a-z]+)$/.exec(pathname);
    if (match && request.method === 'POST') return act(env, user, decodeURIComponent(match[1]!), match[2]!);
    return new Response('Not found', { status: 404 });
}
