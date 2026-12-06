import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider';

export interface Env {
    /** Grants, tokens and registered clients (stored hashed / encrypted by the provider). */
    OAUTH_KV: KVNamespace;
    /** Injected by OAuthProvider for the default handler. */
    OAUTH_PROVIDER: OAuthHelpers;
    /** Public origin of this Worker, e.g. https://nb2026.example.workers.dev (no trailing slash). */
    PUBLIC_URL: string;
    /** Google OAuth client (Web application) credentials. Worker secrets. */
    GOOGLE_CLIENT_ID: string;
    GOOGLE_CLIENT_SECRET: string;
    /** Members (users) and website sessions. Anyone active here may connect to MCP. */
    DB: D1Database;
}

/** Props stored on each grant; the MCP handler receives them as ctx.props. */
export interface AuthProps {
    /** Google account id; checked against D1 on every MCP request. */
    sub: string;
    email: string;
}
