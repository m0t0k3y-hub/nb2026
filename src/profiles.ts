// Member profiles (D1 `profiles`): what members tell their AI assistant about themselves.

export interface Profile {
    nickname: string;
    occupation: string;
    interests: string;
    about: string;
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

export const emptyProfile = (): Profile => ({
    nickname: '',
    occupation: '',
    interests: '',
    about: '',
    share_with_ai: true,
    updated_at: null,
    updated_via: null
});

type Row = Omit<Profile, 'share_with_ai'> & { share_with_ai: number };
const fromRow = (row: Row): Profile => ({ ...row, share_with_ai: row.share_with_ai === 1 });

export async function getProfile(db: D1Database, googleSub: string): Promise<Profile> {
    const row = await db
        .prepare('SELECT nickname, occupation, interests, about, share_with_ai, updated_at, updated_via FROM profiles WHERE google_sub = ?')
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
export function parseProfileForm(form: FormData): { profile: ProfileText & { share_with_ai: boolean } } | { error: string } {
    const text = {} as ProfileText;
    for (const field of PROFILE_FIELDS) {
        const cleaned = cleanField(field.key, String(form.get(field.key) ?? ''));
        if ('error' in cleaned) return cleaned;
        text[field.key] = cleaned.value;
    }
    return { profile: { ...text, share_with_ai: form.get('share_with_ai') === '1' } };
}

export async function saveProfile(db: D1Database, googleSub: string, profile: ProfileText & { share_with_ai: boolean }): Promise<void> {
    await db
        .prepare(
            `INSERT INTO profiles (google_sub, nickname, occupation, interests, about, share_with_ai, updated_at, updated_via)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'web')
             ON CONFLICT (google_sub) DO UPDATE SET nickname = excluded.nickname, occupation = excluded.occupation,
               interests = excluded.interests, about = excluded.about, share_with_ai = excluded.share_with_ai,
               updated_at = excluded.updated_at, updated_via = 'web'`
        )
        .bind(
            googleSub,
            profile.nickname,
            profile.occupation,
            profile.interests,
            profile.about,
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
    fields: Partial<ProfileText>
): Promise<Profile> {
    const keys = PROFILE_FIELDS.map(f => f.key).filter(key => fields[key] !== undefined);
    if (keys.length === 0) return getProfile(db, googleSub);
    const t = Math.floor(Date.now() / 1000);
    // Column names come from PROFILE_FIELDS only, never from input.
    await db
        .prepare(
            `INSERT INTO profiles (google_sub, ${keys.join(', ')}, updated_at, updated_via) VALUES (?, ${keys.map(() => '?').join(', ')}, ?, 'ai')
             ON CONFLICT (google_sub) DO UPDATE SET ${keys.map(k => `${k} = excluded.${k}`).join(', ')}, updated_at = excluded.updated_at, updated_via = 'ai'`
        )
        .bind(googleSub, ...keys.map(k => fields[k]!), t)
        .run();
    return getProfile(db, googleSub);
}
