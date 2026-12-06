// Members (D1 `users`) and website sessions (D1 `sessions`).

export interface User {
    google_sub: string;
    email: string;
    status: 'active' | 'suspended';
    role: 'member' | 'admin';
    created_at: number;
    last_login_at: number;
}

const now = () => Math.floor(Date.now() / 1000);
const SESSION_SECONDS = 30 * 24 * 60 * 60;

/** OAuth grant user id for a member. Grants are revoked by this id when a member leaves. */
export const grantUserId = (googleSub: string) => `google-${googleSub}`;

export async function findUser(db: D1Database, googleSub: string): Promise<User | null> {
    return db.prepare('SELECT * FROM users WHERE google_sub = ?').bind(googleSub).first<User>();
}

export async function isActiveMember(db: D1Database, googleSub: string): Promise<boolean> {
    const row = await db
        .prepare("SELECT 1 AS ok FROM users WHERE google_sub = ? AND status = 'active'")
        .bind(googleSub)
        .first<{ ok: number }>();
    return row !== null;
}

/** Registers a new member or records a login; returns the member. */
export async function upsertUser(db: D1Database, googleSub: string, email: string): Promise<User> {
    const t = now();
    await db
        .prepare(
            `INSERT INTO users (google_sub, email, status, created_at, last_login_at) VALUES (?, ?, 'active', ?, ?)
             ON CONFLICT (google_sub) DO UPDATE SET email = excluded.email, last_login_at = excluded.last_login_at`
        )
        .bind(googleSub, email, t, t)
        .run();
    return (await findUser(db, googleSub))!;
}

export async function deleteUser(db: D1Database, googleSub: string): Promise<void> {
    await db.batch([
        db.prepare('DELETE FROM sessions WHERE google_sub = ?').bind(googleSub),
        db.prepare('DELETE FROM profiles WHERE google_sub = ?').bind(googleSub),
        db.prepare('DELETE FROM users WHERE google_sub = ?').bind(googleSub)
    ]);
}

async function sha256(value: string): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
    return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function randomToken(): string {
    return [...crypto.getRandomValues(new Uint8Array(32))].map(b => b.toString(16).padStart(2, '0')).join('');
}

export const SESSION_COOKIE = '__Host-nb2026-session';

/** Creates a session and returns the Set-Cookie value. */
export async function createSession(db: D1Database, googleSub: string): Promise<string> {
    const token = randomToken();
    await db
        .prepare('INSERT INTO sessions (token_hash, google_sub, expires_at) VALUES (?, ?, ?)')
        .bind(await sha256(token), googleSub, now() + SESSION_SECONDS)
        .run();
    return `${SESSION_COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${SESSION_SECONDS}`;
}

export function readCookie(request: Request, name: string): string | undefined {
    for (const part of (request.headers.get('Cookie') ?? '').split(';')) {
        const [key, ...rest] = part.trim().split('=');
        if (key === name) return rest.join('=');
    }
    return undefined;
}

/** The signed-in member for this request, if the session is valid and the member is active. */
export async function currentUser(db: D1Database, request: Request): Promise<User | null> {
    const token = readCookie(request, SESSION_COOKIE);
    if (!token) return null;
    return db
        .prepare(
            `SELECT users.* FROM sessions JOIN users USING (google_sub)
             WHERE sessions.token_hash = ? AND sessions.expires_at > ? AND users.status = 'active'`
        )
        .bind(await sha256(token), now())
        .first<User>();
}

/** Ends the session and returns a Set-Cookie value that clears it. */
export async function endSession(db: D1Database, request: Request): Promise<string> {
    const token = readCookie(request, SESSION_COOKIE);
    if (token) await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256(token)).run();
    return `${SESSION_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`;
}

export interface MemberPage {
    users: User[];
    total: number;
}

/** Members for the admin list, newest first, optionally filtered by an email substring. */
export async function listUsers(db: D1Database, options: { query?: string; limit: number; offset: number }): Promise<MemberPage> {
    const pattern = `%${(options.query ?? '').replace(/[\\%_]/g, c => `\\${c}`)}%`;
    const where = "WHERE email LIKE ? ESCAPE '\\'";
    const [rows, count] = await db.batch<User | { total: number }>([
        db.prepare(`SELECT * FROM users ${where} ORDER BY created_at DESC, google_sub LIMIT ? OFFSET ?`).bind(pattern, options.limit, options.offset),
        db.prepare(`SELECT COUNT(*) AS total FROM users ${where}`).bind(pattern)
    ]);
    return { users: (rows!.results ?? []) as User[], total: ((count!.results ?? [])[0] as { total: number } | undefined)?.total ?? 0 };
}

export async function setUserStatus(db: D1Database, googleSub: string, status: User['status']): Promise<void> {
    const statements = [db.prepare('UPDATE users SET status = ? WHERE google_sub = ?').bind(status, googleSub)];
    // A suspended member is signed out of the website too.
    if (status === 'suspended') statements.push(db.prepare('DELETE FROM sessions WHERE google_sub = ?').bind(googleSub));
    await db.batch(statements);
}

export async function setUserRole(db: D1Database, googleSub: string, role: User['role']): Promise<void> {
    await db.prepare('UPDATE users SET role = ? WHERE google_sub = ?').bind(role, googleSub).run();
}
