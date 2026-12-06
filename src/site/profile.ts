// /profile: members write what their AI assistant should know about them.
import type { Env } from '../env';
import { escape, page } from '../html';
import { getProfile, parseProfileForm, PROFILE_FIELDS, type ProfileText, saveProfile } from '../profiles';
import { currentUser, type User } from '../users';

type FormValues = ProfileText & { share_with_ai: boolean };

function form(user: User, profile: FormValues, message?: { text: string; error?: boolean }): string {
    const fields = PROFILE_FIELDS.map(field => {
        const value = escape(profile[field.key]);
        const input = field.multiline
            ? `<textarea id="${field.key}" name="${field.key}" rows="${field.max > 500 ? 5 : 3}" maxlength="${field.max}">${value}</textarea>`
            : `<input id="${field.key}" name="${field.key}" value="${value}" maxlength="${field.max}">`;
        return `<div class="field"><label for="${field.key}">${field.label}</label>${input}<div class="meta">${escape(field.hint)}（${field.max} 文字まで）</div></div>`;
    }).join('');
    return `<h1>プロフィール</h1>
<p class="muted">ここに書いた内容は、nb2026 のスキルを使うときに AI アシスタントが読み込みます。呼び方や、あらかじめ知っておいてほしいことを書いておくと、毎回説明しなくて済みます。どれも空欄のままでかまいません。</p>
${message ? `<div class="card flash${message.error ? ' error' : ''}">${escape(message.text)}</div>` : ''}
<form method="post" action="/profile" class="profile">
${fields}
<div class="field check"><label><input type="checkbox" name="share_with_ai" value="1"${profile.share_with_ai ? ' checked' : ''}> AI アシスタントにプロフィールを読み込ませる</label>
<div class="meta">オフにすると、保存した内容はスキルから読めなくなります（内容は残ります）。</div></div>
<p><button class="btn">保存する</button></p>
</form>
<p class="muted note">プロフィールは、${escape(user.email)} で接続を許可した AI アシスタント（ChatGPT、Claude など）に送られ、その AI サービスの規約に従って扱われます。人に知られたくないことは書かないでください。</p>`;
}

export async function profileRoute(request: Request, env: Env): Promise<Response | null> {
    if (new URL(request.url).pathname !== '/profile') return null;
    const user = await currentUser(env.DB, request);
    if (!user) return new Response(null, { status: 303, headers: { Location: '/' } });
    const options = { signedIn: true, admin: user.role === 'admin' };

    if (request.method === 'GET') {
        const saved = new URL(request.url).searchParams.get('saved') === '1';
        const profile = await getProfile(env.DB, user.google_sub);
        return page('プロフィール', form(user, profile, saved ? { text: '保存しました。' } : undefined), options);
    }
    if (request.method === 'POST') {
        const formData = await request.formData();
        const parsed = parseProfileForm(formData);
        if ('error' in parsed) {
            // Show what they typed back so nothing is lost.
            const typed = { share_with_ai: formData.get('share_with_ai') === '1' } as FormValues;
            for (const field of PROFILE_FIELDS) typed[field.key] = String(formData.get(field.key) ?? '');
            return page('プロフィール', form(user, typed, { text: parsed.error, error: true }), { ...options, status: 400 });
        }
        await saveProfile(env.DB, user.google_sub, parsed.profile);
        return new Response(null, { status: 303, headers: { Location: '/profile?saved=1' } });
    }
    return new Response('Method not allowed', { status: 405 });
}
