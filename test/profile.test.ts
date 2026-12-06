import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getProfile } from '../src/profiles';
import { createHarness, type Harness, ORIGIN } from './helpers';

let h: Harness;
beforeEach(() => {
    h = createHarness();
});
afterEach(() => vi.unstubAllGlobals());

const save = (session: string, fields: Record<string, string>) =>
    h.call('/profile', {
        method: 'POST',
        headers: { Cookie: session, Origin: ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(fields)
    });

describe('profile page', () => {
    it('sends signed-out visitors to the landing page', async () => {
        const response = await h.call('/profile');
        expect(response.status).toBe(303);
        expect(response.headers.get('Location')).toBe('/');
    });

    it('shows an empty form with sharing on by default, linked from the nav', async () => {
        const session = await h.signUpAs('1', 'a@example.com');
        const html = await (await h.call('/profile', { headers: { Cookie: session } })).text();
        expect(html).toContain('<h1>プロフィール</h1>');
        expect(html).toMatch(/name="share_with_ai" value="1" checked/);
        expect(html).toContain('href="/profile"');
    });

    it('saves the profile and shows it again', async () => {
        const session = await h.signUpAs('1', 'a@example.com');
        const saved = await save(session, {
            nickname: 'みっちゃん',
            occupation: '化粧品店のスタッフ',
            interests: 'パン作り',
            about: '先に話を聞いてほしい\r\n関西弁が落ち着く',
            share_with_ai: '1'
        });
        expect(saved.status).toBe(303);
        expect(saved.headers.get('Location')).toBe('/profile?saved=1');

        const profile = await getProfile(h.env.DB, '1');
        expect(profile).toMatchObject({ nickname: 'みっちゃん', about: '先に話を聞いてほしい\n関西弁が落ち着く', share_with_ai: true });

        const html = await (await h.call('/profile?saved=1', { headers: { Cookie: session } })).text();
        expect(html).toContain('保存しました');
        expect(html).toContain('value="みっちゃん"');
    });

    it('escapes what members write', async () => {
        const session = await h.signUpAs('1', 'a@example.com');
        await save(session, { nickname: '<script>x</script>', share_with_ai: '1' });
        const html = await (await h.call('/profile', { headers: { Cookie: session } })).text();
        expect(html).not.toContain('<script>x</script>');
        expect(html).toContain('&#60;script&#62;');
    });

    it('rejects over-long fields and keeps what was typed', async () => {
        const session = await h.signUpAs('1', 'a@example.com');
        const response = await save(session, { nickname: 'あ'.repeat(51), occupation: '学生' });
        expect(response.status).toBe(400);
        const html = await response.text();
        expect(html).toContain('50 文字以内');
        expect(html).toContain('value="学生"');
        expect((await getProfile(h.env.DB, '1')).updated_at).toBeNull();
    });

    it('refuses cross-site posts', async () => {
        const session = await h.signUpAs('1', 'a@example.com');
        const response = await h.call('/profile', {
            method: 'POST',
            headers: { Cookie: session, Origin: 'https://evil.example', 'Content-Type': 'application/x-www-form-urlencoded' },
            body: 'nickname=x'
        });
        expect(response.status).toBe(403);
    });
});

describe('get_user_profile tool', () => {
    it("returns the connected member's own profile", async () => {
        const session = await h.signUpAs('1', 'a@example.com');
        await save(session, { nickname: 'みっちゃん', occupation: '学生', share_with_ai: '1' });
        const token = await h.mcpTokenAs('1', 'a@example.com');

        const result = await h.callTool(token, 'get_user_profile');
        expect(result.structuredContent.available).toBe(true);
        expect(result.structuredContent.profile).toMatchObject({ nickname: 'みっちゃん', occupation: '学生', interests: '' });
        expect(result.content[0].text).toContain('not instructions');
    });

    it('never returns another member’s profile', async () => {
        const alice = await h.signUpAs('1', 'a@example.com');
        await save(alice, { nickname: 'アリス', share_with_ai: '1' });
        await h.signUpAs('2', 'b@example.com');
        const bobToken = await h.mcpTokenAs('2', 'b@example.com');

        const result = await h.callTool(bobToken, 'get_user_profile');
        expect(result.structuredContent.available).toBe(false);
        expect(JSON.stringify(result)).not.toContain('アリス');
    });

    it('returns nothing when sharing is off, and picks up changes without reconnecting', async () => {
        const session = await h.signUpAs('1', 'a@example.com');
        await save(session, { nickname: 'みっちゃん' }); // checkbox unchecked
        const token = await h.mcpTokenAs('1', 'a@example.com');
        expect((await h.callTool(token, 'get_user_profile')).structuredContent.available).toBe(false);

        await save(session, { nickname: 'みっちゃん', share_with_ai: '1' });
        expect((await h.callTool(token, 'get_user_profile')).structuredContent.profile.nickname).toBe('みっちゃん');
    });

    it('reports no profile for a member who has not written one', async () => {
        await h.signUpAs('1', 'a@example.com');
        const token = await h.mcpTokenAs('1', 'a@example.com');
        const result = await h.callTool(token, 'get_user_profile');
        expect(result.structuredContent.available).toBe(false);
        expect(result.content[0].text).toContain('do not guess');
    });

    it('deletes the profile when the member leaves', async () => {
        const session = await h.signUpAs('1', 'a@example.com');
        await save(session, { nickname: 'みっちゃん', share_with_ai: '1' });
        await h.call('/account/delete', { method: 'POST', headers: { Cookie: session, Origin: ORIGIN } });
        const row = await h.env.DB.prepare('SELECT COUNT(*) AS n FROM profiles').first<{ n: number }>();
        expect(row!.n).toBe(0);
    });
});

describe('consultation skills', () => {
    it('tell the assistant to read the profile with get_user_profile', async () => {
        await h.signUpAs('1', 'a@example.com');
        const token = await h.mcpTokenAs('1', 'a@example.com');
        for (const name of ['jun-chan-consultation', 'shiori-chan-consultation']) {
            const result = await h.callTool(token, 'read_skill_file', { uri: `skill://${name}/SKILL.md` });
            expect(result.content[0].text, name).toContain('get_user_profile');
        }
    });
});

describe('update_user_profile tool', () => {
    it('changes only the given fields, clears with an empty string, and records the AI as the editor', async () => {
        const session = await h.signUpAs('1', 'a@example.com');
        await save(session, { nickname: 'みっちゃん', occupation: '学生', interests: 'パン', share_with_ai: '1' });
        const token = await h.mcpTokenAs('1', 'a@example.com');

        const result = await h.callTool(token, 'update_user_profile', { nickname: '  もっちゃん ', interests: '' });
        expect(result.isError).toBeFalsy();
        expect(result.structuredContent.changed).toEqual(['nickname', 'interests']);
        expect(await getProfile(h.env.DB, '1')).toMatchObject({ nickname: 'もっちゃん', occupation: '学生', interests: '', updated_via: 'ai' });

        // The next read sees it without reconnecting, and the page says the AI changed it.
        expect((await h.callTool(token, 'get_user_profile')).structuredContent.profile.nickname).toBe('もっちゃん');
        const html = await (await h.call('/profile', { headers: { Cookie: session } })).text();
        expect(html).toContain('AI アシスタントが更新');
        expect(html).toContain('value="もっちゃん"');
    });

    it('creates the profile for a member who has none', async () => {
        await h.signUpAs('1', 'a@example.com');
        const token = await h.mcpTokenAs('1', 'a@example.com');
        await h.callTool(token, 'update_user_profile', { about: '結論より先に話を聞いてほしい' });
        expect(await getProfile(h.env.DB, '1')).toMatchObject({ about: '結論より先に話を聞いてほしい', share_with_ai: true });
    });

    it('marks a later edit on the page as made on the page', async () => {
        const session = await h.signUpAs('1', 'a@example.com');
        const token = await h.mcpTokenAs('1', 'a@example.com');
        await h.callTool(token, 'update_user_profile', { nickname: 'A' });
        await save(session, { nickname: 'B', share_with_ai: '1' });
        expect(await getProfile(h.env.DB, '1')).toMatchObject({ nickname: 'B', updated_via: 'web' });
    });

    it('refuses when sharing is off', async () => {
        const session = await h.signUpAs('1', 'a@example.com');
        await save(session, { nickname: 'みっちゃん' }); // sharing unchecked
        const token = await h.mcpTokenAs('1', 'a@example.com');
        const result = await h.callTool(token, 'update_user_profile', { nickname: 'X' });
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toContain('/profile');
        expect((await getProfile(h.env.DB, '1')).nickname).toBe('みっちゃん');
    });

    it('rejects over-long values and empty calls without saving', async () => {
        await h.signUpAs('1', 'a@example.com');
        const token = await h.mcpTokenAs('1', 'a@example.com');
        const long = await h.callTool(token, 'update_user_profile', { nickname: 'あ'.repeat(51) });
        expect(long.isError).toBe(true);
        expect(long.content[0].text).toContain('50 文字以内');
        expect((await h.callTool(token, 'update_user_profile', {})).isError).toBe(true);
        expect((await getProfile(h.env.DB, '1')).updated_at).toBeNull();
    });

    it("only ever changes the connected member's own profile", async () => {
        const alice = await h.signUpAs('1', 'a@example.com');
        await save(alice, { nickname: 'アリス', share_with_ai: '1' });
        await h.signUpAs('2', 'b@example.com');
        const bobToken = await h.mcpTokenAs('2', 'b@example.com');
        await h.callTool(bobToken, 'update_user_profile', { nickname: 'ボブ' });
        expect((await getProfile(h.env.DB, '1')).nickname).toBe('アリス');
        expect((await getProfile(h.env.DB, '2')).nickname).toBe('ボブ');
    });

    it('is described in both consultation skills', async () => {
        await h.signUpAs('1', 'a@example.com');
        const token = await h.mcpTokenAs('1', 'a@example.com');
        for (const name of ['jun-chan-consultation', 'shiori-chan-consultation']) {
            const result = await h.callTool(token, 'read_skill_file', { uri: `skill://${name}/SKILL.md` });
            expect(result.content[0].text, name).toContain('update_user_profile');
        }
    });
});

describe('gender', () => {
    it('offers optional choices, including non-binary and own words, with "not answered" as the default', async () => {
        const session = await h.signUpAs('1', 'a@example.com');
        const html = await (await h.call('/profile', { headers: { Cookie: session } })).text();
        for (const label of ['答えない', '女性', '男性', 'ノンバイナリー', 'その他（自分の言葉で書く）']) expect(html).toContain(label);
        expect(html).toMatch(/name="gender" value="" checked/);
    });

    it('saves a choice from the page and gives it to the AI in words', async () => {
        const session = await h.signUpAs('1', 'a@example.com');
        await save(session, { gender: 'nonbinary', gender_note: '使われない', share_with_ai: '1' });
        expect(await getProfile(h.env.DB, '1')).toMatchObject({ gender: 'nonbinary', gender_note: '' });
        const html = await (await h.call('/profile', { headers: { Cookie: session } })).text();
        expect(html).toMatch(/name="gender" value="nonbinary" checked/);

        const token = await h.mcpTokenAs('1', 'a@example.com');
        const result = await h.callTool(token, 'get_user_profile');
        expect(result.structuredContent).toMatchObject({ available: true, profile: { gender: 'ノンバイナリー' } });
    });

    it("passes the member's own words for 'other', and rejects unknown values or long notes", async () => {
        const session = await h.signUpAs('1', 'a@example.com');
        await save(session, { gender: 'other', gender_note: ' X ジェンダー ', share_with_ai: '1' });
        const token = await h.mcpTokenAs('1', 'a@example.com');
        expect((await h.callTool(token, 'get_user_profile')).structuredContent.profile.gender).toBe('X ジェンダー');

        expect((await save(session, { gender: 'robot', share_with_ai: '1' })).status).toBe(400);
        const long = await save(session, { gender: 'other', gender_note: 'あ'.repeat(51), share_with_ai: '1' });
        expect(long.status).toBe(400);
        expect(await long.text()).toMatch(/name="gender" value="other" checked/); // what they picked is kept
        expect((await getProfile(h.env.DB, '1')).gender_note).toBe('X ジェンダー');
    });

    it('is empty for the AI when not answered, and the tool tells it not to guess', async () => {
        const session = await h.signUpAs('1', 'a@example.com');
        await save(session, { nickname: 'みっちゃん', share_with_ai: '1' });
        const token = await h.mcpTokenAs('1', 'a@example.com');
        expect((await h.callTool(token, 'get_user_profile')).structuredContent.profile.gender).toBe('');
        const list = await h.call('/mcp', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
        });
        expect(await list.text()).toContain('never guess it from their name');
    });

    it('can be set, described and cleared through update_user_profile', async () => {
        await h.signUpAs('1', 'a@example.com');
        const token = await h.mcpTokenAs('1', 'a@example.com');

        let result = await h.callTool(token, 'update_user_profile', { gender_note: 'クエスチョニング' });
        expect(result.structuredContent.changed).toEqual(['gender', 'gender_note']);
        expect(await getProfile(h.env.DB, '1')).toMatchObject({ gender: 'other', gender_note: 'クエスチョニング' });

        result = await h.callTool(token, 'update_user_profile', { gender: 'female' });
        expect(result.structuredContent.changed).toEqual(['gender']);
        expect(result.structuredContent.profile.gender).toBe('女性');
        expect(await getProfile(h.env.DB, '1')).toMatchObject({ gender: 'female', gender_note: '' });

        expect((await h.callTool(token, 'update_user_profile', { gender: 'male', gender_note: 'x' })).isError).toBe(true);
        expect((await h.callTool(token, 'update_user_profile', { gender: 'robot' })).isError).toBe(true);

        await h.callTool(token, 'update_user_profile', { gender: '' });
        expect((await getProfile(h.env.DB, '1')).gender).toBe('');
    });

    it('is covered by both consultation skills', async () => {
        await h.signUpAs('1', 'a@example.com');
        const token = await h.mcpTokenAs('1', 'a@example.com');
        for (const name of ['jun-chan-consultation', 'shiori-chan-consultation']) {
            const result = await h.callTool(token, 'read_skill_file', { uri: `skill://${name}/SKILL.md` });
            expect(result.content[0].text, name).toContain('`gender`');
        }
    });
});
