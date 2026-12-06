// Member profiles (D1 `profiles`): what members tell their AI assistant about themselves.

export interface Profile {
    nickname: string;
    occupation: string;
    interests: string;
    about: string;
    share_with_ai: boolean;
    updated_at: number | null;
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
    updated_at: null
});

type Row = Omit<Profile, 'share_with_ai'> & { share_with_ai: number };
const fromRow = (row: Row): Profile => ({ ...row, share_with_ai: row.share_with_ai === 1 });

export async function getProfile(db: D1Database, googleSub: string): Promise<Profile> {
    const row = await db
        .prepare('SELECT nickname, occupation, interests, about, share_with_ai, updated_at FROM profiles WHERE google_sub = ?')
        .bind(googleSub)
        .first<Row>();
    return row ? fromRow(row) : emptyProfile();
}

/** Validates form input. Returns the cleaned profile, or the first error message. */
export function parseProfileForm(form: FormData): { profile: ProfileText & { share_with_ai: boolean } } | { error: string } {
    const text = {} as ProfileText;
    for (const field of PROFILE_FIELDS) {
        const value = String(form.get(field.key) ?? '')
            .replace(/\r\n?/g, '\n')
            .trim();
        if ([...value].length > field.max) return { error: `「${field.label}」は ${field.max} 文字以内で入力してください。` };
        text[field.key] = value;
    }
    return { profile: { ...text, share_with_ai: form.get('share_with_ai') === '1' } };
}

export async function saveProfile(db: D1Database, googleSub: string, profile: ProfileText & { share_with_ai: boolean }): Promise<void> {
    await db
        .prepare(
            `INSERT INTO profiles (google_sub, nickname, occupation, interests, about, share_with_ai, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (google_sub) DO UPDATE SET nickname = excluded.nickname, occupation = excluded.occupation,
               interests = excluded.interests, about = excluded.about, share_with_ai = excluded.share_with_ai,
               updated_at = excluded.updated_at`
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
                    profiles.share_with_ai, profiles.updated_at
             FROM users LEFT JOIN profiles USING (google_sub) WHERE users.google_sub = ?`
        )
        .bind(googleSub)
        .first<{ status: string } & Partial<Row>>();
    if (!row || row.status !== 'active') return { active: false, sharedProfile: null };
    if (row.share_with_ai !== 1) return { active: true, sharedProfile: null };
    return { active: true, sharedProfile: fromRow(row as Row) };
}
