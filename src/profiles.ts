// Member profiles (D1 `profiles`): what members tell their AI assistant about themselves.

export interface Profile {
    nickname: string;
    occupation: string;
    interests: string;
    about: string;
    gender: Gender;
    gender_note: string;
    share_with_ai: boolean;
    updated_at: number | null;
    updated_via: 'web' | 'ai' | null;
}

/** Form fields, their labels and length limits (characters). */
export const PROFILE_FIELDS = [
    { key: 'nickname', label: '呼んでほしい名前', hint: '例: みっちゃん、田中さん', max: 50, multiline: false },
    { key: 'occupation', label: '仕事・立場', hint: '例: 化粧品店のスタッフ、子育て中、学生', max: 100, multiline: false },
    { key: 'interests', label: '好きなこと・興味', hint: '例: 旅行、パン作り、ランニング', max: 300, multiline: true },
    { key: 'about', label: '相談の前に知っておいてほしいこと', hint: '例: 結論より先に話を聞いてほしい、関西弁が落ち着く', max: 1000, multiline: true }
] as const;

export type ProfileText = Record<(typeof PROFILE_FIELDS)[number]['key'], string>;

/** Gender is optional. "other" lets members describe it in their own words (gender_note). */
export const GENDER_OPTIONS = [
    { value: '', label: '答えない' },
    { value: 'female', label: '女性' },
    { value: 'male', label: '男性' },
    { value: 'nonbinary', label: 'ノンバイナリー' },
    { value: 'other', label: 'その他（自分の言葉で書く）' }
] as const;
export type Gender = (typeof GENDER_OPTIONS)[number]['value'];
export const GENDER_NOTE_MAX = 50;
export const isGender = (value: string): value is Gender => GENDER_OPTIONS.some(o => o.value === value);

export type ProfileGender = { gender: Gender; gender_note: string };
/** Everything a member can write, text fields and gender. */
export type ProfileInput = ProfileText & ProfileGender;

/** Validates a gender choice and its note. The note is dropped unless the choice is "other". */
export function cleanGender(gender: string, note: string): ProfileGender | { error: string } {
    if (!isGender(gender)) return { error: '性別の選択肢が正しくありません。' };
    if (gender !== 'other') return { gender, gender_note: '' };
    const gender_note = note.replace(/\s+/g, ' ').trim();
    if ([...gender_note].length > GENDER_NOTE_MAX) return { error: `性別の説明は ${GENDER_NOTE_MAX} 文字以内で入力してください。` };
    return { gender, gender_note };
}

/** How the member describes their gender, in words, for the AI assistant ('' if not answered). */
export function genderText(profile: ProfileGender): string {
    if (profile.gender === 'other') return profile.gender_note || 'その他';
    return profile.gender ? GENDER_OPTIONS.find(o => o.value === profile.gender)!.label : '';
}

export const emptyProfile = (): Profile => ({
    nickname: '',
    occupation: '',
    interests: '',
    about: '',
    gender: '',
    gender_note: '',
    share_with_ai: true,
    updated_at: null,
    updated_via: null
});

type Row = Omit<Profile, 'share_with_ai'> & { share_with_ai: number };
const fromRow = (row: Row): Profile => ({ ...row, share_with_ai: row.share_with_ai === 1 });

export async function getProfile(db: D1Database, googleSub: string): Promise<Profile> {
    const row = await db
        .prepare('SELECT nickname, occupation, interests, about, gender, gender_note, share_with_ai, updated_at, updated_via FROM profiles WHERE google_sub = ?')
        .bind(googleSub)
        .first<Row>();
    return row ? fromRow(row) : emptyProfile();
}

export type ProfileKey = (typeof PROFILE_FIELDS)[number]['key'];

/** Normalizes one field and checks its length. Returns the cleaned value or an error message. */
export function cleanField(key: ProfileKey, raw: string): { value: string } | { error: string } {
    const field = PROFILE_FIELDS.find(f => f.key === key)!;
    const value = raw.replace(/\r\n?/g, '\n').trim();
    if ([...value].length > field.max) return { error: `「${field.label}」は ${field.max} 文字以内で入力してください。` };
    return { value };
}

/** Validates form input. Returns the cleaned profile, or the first error message. */
export function parseProfileForm(form: FormData): { profile: ProfileInput & { share_with_ai: boolean } } | { error: string } {
    const text = {} as ProfileText;
    for (const field of PROFILE_FIELDS) {
        const cleaned = cleanField(field.key, String(form.get(field.key) ?? ''));
        if ('error' in cleaned) return cleaned;
        text[field.key] = cleaned.value;
    }
    const gender = cleanGender(String(form.get('gender') ?? ''), String(form.get('gender_note') ?? ''));
    if ('error' in gender) return gender;
    return { profile: { ...text, ...gender, share_with_ai: form.get('share_with_ai') === '1' } };
}

export async function saveProfile(db: D1Database, googleSub: string, profile: ProfileInput & { share_with_ai: boolean }): Promise<void> {
    await db
        .prepare(
            `INSERT INTO profiles (google_sub, nickname, occupation, interests, about, gender, gender_note, share_with_ai, updated_at, updated_via)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'web')
             ON CONFLICT (google_sub) DO UPDATE SET nickname = excluded.nickname, occupation = excluded.occupation,
               interests = excluded.interests, about = excluded.about, gender = excluded.gender,
               gender_note = excluded.gender_note, share_with_ai = excluded.share_with_ai,
               updated_at = excluded.updated_at, updated_via = 'web'`
        )
        .bind(
            googleSub,
            profile.nickname,
            profile.occupation,
            profile.interests,
            profile.about,
            profile.gender,
            profile.gender_note,
            profile.share_with_ai ? 1 : 0,
            Math.floor(Date.now() / 1000)
        )
        .run();
}

/**
 * One query per MCP request: whether the member is active, and the profile they share with
 * their AI assistant (null when they have none or chose not to share).
 */
export async function memberForMcp(
    db: D1Database,
    googleSub: string
): Promise<{ active: boolean; sharedProfile: Profile | null }> {
    const row = await db
        .prepare(
            `SELECT users.status, profiles.nickname, profiles.occupation, profiles.interests, profiles.about,
                    profiles.gender, profiles.gender_note,
                    profiles.share_with_ai, profiles.updated_at, profiles.updated_via,
                    profiles.google_sub IS NOT NULL AS has_profile
             FROM users LEFT JOIN profiles USING (google_sub) WHERE users.google_sub = ?`
        )
        .bind(googleSub)
        .first<{ status: string; has_profile: number } & Partial<Row>>();
    if (!row || row.status !== 'active') return { active: false, sharedProfile: null };
    if (!row.has_profile) return { active: true, sharedProfile: emptyProfile() }; // sharing is on by default
    if (row.share_with_ai !== 1) return { active: true, sharedProfile: null };
    return { active: true, sharedProfile: fromRow(row as Row) };
}

/**
 * Changes only the given fields (an empty string clears one), for the update_user_profile tool.
 * Creates the profile with sharing on if the member has none. Returns the saved profile.
 */
export async function updateProfileFields(
    db: D1Database,
    googleSub: string,
    fields: Partial<ProfileInput>
): Promise<Profile> {
    const columns: (keyof ProfileInput)[] = [...PROFILE_FIELDS.map(f => f.key), 'gender', 'gender_note'];
    const keys = columns.filter(key => fields[key] !== undefined);
    if (keys.length === 0) return getProfile(db, googleSub);
    const t = Math.floor(Date.now() / 1000);
    // Column names come from the fixed list above, never from input.
    await db
        .prepare(
            `INSERT INTO profiles (google_sub, ${keys.join(', ')}, updated_at, updated_via) VALUES (?, ${keys.map(() => '?').join(', ')}, ?, 'ai')
             ON CONFLICT (google_sub) DO UPDATE SET ${keys.map(k => `${k} = excluded.${k}`).join(', ')}, updated_at = excluded.updated_at, updated_via = 'ai'`
        )
        .bind(googleSub, ...keys.map(k => fields[k]!), t)
        .run();
    return getProfile(db, googleSub);
}
