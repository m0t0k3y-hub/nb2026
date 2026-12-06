// /profile: members write what their AI assistant should know about them.
import type { Env } from '../env';
import { escape, page } from '../html';
import { GENDER_NOTE_MAX, GENDER_OPTIONS, getProfile, isGender, parseProfileForm, PROFILE_FIELDS, type ProfileInput, saveProfile } from '../profiles';
import { currentUser, type User } from '../users';

type FormValues = ProfileInput & { share_with_ai: boolean; updated_at?: number | null; updated_via?: 'web' | 'ai' | null };

const formatDate = (seconds: number) =>
    new Date(seconds * 1000).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', dateStyle: 'medium', timeStyle: 'short' });

function form(user: User, profile: FormValues, message?: { text: string; error?: boolean }): string {
    const fields = PROFILE_FIELDS.map(field => {
        const value = escape(profile[field.key]);
        const input = field.multiline
            ? `<textarea id="${field.key}" name="${field.key}" rows="${field.max > 500 ? 5 : 3}" maxlength="${field.max}">${value}</textarea>`
            : `<input id="${field.key}" name="${field.key}" value="${value}" maxlength="${field.max}">`;
        return `<div class="field"><label for="${field.key}">${field.label}</label>${input}<div class="meta">${escape(field.hint)}（${field.max} 文字まで）</div></div>`;
    });
    const choices = GENDER_OPTIONS.map(
        o => `<label class="choice"><input type="radio" name="gender" value="${o.value}"${profile.gender === o.value ? ' checked' : ''}> ${o.label}</label>`
    ).join('');
    const gender = `<fieldset class="field"><legend>性別（任意）</legend>${choices}
<input id="gender_note" name="gender_note" value="${escape(profile.gender_note)}" maxlength="${GENDER_NOTE_MAX}" aria-label="性別を自分の言葉で">
<div class="meta">「その他」を選んだときに、自分の言葉で書けます（例: X ジェンダー、クエスチョニング。${GENDER_NOTE_MAX} 文字まで）。答えなくてもかまいません。AI アシスタントには、呼び方や言葉づかいを合わせるためだけに使い、性別で決めつけた話し方や助言をしないよう伝えています。</div></fieldset>`;
    fields.splice(1, 0, gender); // right after the name
    return `<h1>プロフィール</h1>
<p class="muted">ここに書いた内容は、nb2026 のスキルを使うときに AI アシスタントが読み込みます。呼び方や、あらかじめ知っておいてほしいことを書いておくと、毎回説明しなくて済みます。どれも空欄のままでかまいません。会話の中で AI アシスタントに頼んで更新してもらうこともできます。</p>
${profile.updated_at ? `<p class="meta">最終更新: ${formatDate(profile.updated_at)}（${profile.updated_via === 'ai' ? 'AI アシスタントが更新' : 'このページで更新'}）</p>` : ''}
${message ? `<div class="card flash${message.error ? ' error' : ''}">${escape(message.text)}</div>` : ''}
<form method="post" action="/profile" class="profile">
${fields.join('')}
<div class="field check"><label><input type="checkbox" name="share_with_ai" value="1"${profile.share_with_ai ? ' checked' : ''}> AI アシスタントにプロフィールを読み書きさせる</label>
<div class="meta">オフにすると、AI アシスタントはプロフィールを読むことも更新することもできなくなります（保存した内容は残ります）。</div></div>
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
            const rawGender = String(formData.get('gender') ?? '');
            const typed = {
                share_with_ai: formData.get('share_with_ai') === '1',
                gender: isGender(rawGender) ? rawGender : '',
                gender_note: String(formData.get('gender_note') ?? '')
            } as FormValues;
            for (const field of PROFILE_FIELDS) typed[field.key] = String(formData.get(field.key) ?? '');
            return page('プロフィール', form(user, typed, { text: parsed.error, error: true }), { ...options, status: 400 });
        }
        await saveProfile(env.DB, user.google_sub, parsed.profile);
        return new Response(null, { status: 303, headers: { Location: '/profile?saved=1' } });
    }
    return new Response('Method not allowed', { status: 405 });
}
