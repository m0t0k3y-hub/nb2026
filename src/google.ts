// Minimal Google OpenID Connect client: authorization code + PKCE (S256).

const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';

export interface GoogleConfig {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
}

function base64url(bytes: ArrayBuffer): string {
    return btoa(String.fromCharCode(...new Uint8Array(bytes)))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
}

export function createVerifier(): string {
    return base64url(crypto.getRandomValues(new Uint8Array(32)).buffer);
}

async function challenge(verifier: string): Promise<string> {
    return base64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
}

export async function googleAuthorizeUrl(config: GoogleConfig, state: string, verifier: string): Promise<string> {
    const url = new URL(AUTHORIZE_URL);
    url.search = new URLSearchParams({
        client_id: config.clientId,
        redirect_uri: config.redirectUri,
        response_type: 'code',
        scope: 'openid email',
        state,
        code_challenge: await challenge(verifier),
        code_challenge_method: 'S256',
        prompt: 'select_account'
    }).toString();
    return url.toString();
}

export interface GoogleUser {
    sub: string;
    email: string;
    emailVerified: boolean;
}

/** Exchanges the authorization code and returns the signed-in Google account. */
export async function fetchGoogleUser(config: GoogleConfig, code: string, verifier: string): Promise<GoogleUser> {
    const tokenResponse = await fetch(TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
            grant_type: 'authorization_code',
            code,
            code_verifier: verifier,
            client_id: config.clientId,
            client_secret: config.clientSecret,
            redirect_uri: config.redirectUri
        })
    });
    if (!tokenResponse.ok) throw new Error(`Google token exchange failed: ${tokenResponse.status}`);
    const { access_token } = (await tokenResponse.json()) as { access_token?: string };
    if (!access_token) throw new Error('Google token response had no access_token');

    const userResponse = await fetch(USERINFO_URL, { headers: { Authorization: `Bearer ${access_token}` } });
    if (!userResponse.ok) throw new Error(`Google userinfo failed: ${userResponse.status}`);
    const info = (await userResponse.json()) as { sub?: string; email?: string; email_verified?: boolean };
    if (!info.sub || !info.email) throw new Error('Google userinfo had no sub or email');
    return { sub: info.sub, email: info.email.toLowerCase(), emailVerified: info.email_verified === true };
}

export function isAllowed(email: string, allowList: string): boolean {
    return allowList
        .split(',')
        .map(entry => entry.trim().toLowerCase())
        .filter(Boolean)
        .includes(email.toLowerCase());
}
