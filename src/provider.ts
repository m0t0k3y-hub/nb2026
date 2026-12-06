import { OAuthProvider } from '@cloudflare/workers-oauth-provider';

import { authHandler } from './auth-handler';
import type { AuthProps, Env } from './env';
import { mcpHandler } from './mcp';
import { isActiveMember } from './users';

export const SCOPE = 'skills:read';

/**
 * Wraps the MCP endpoint in an OAuth 2.1 authorization server (this Worker is both the
 * authorization server and the protected resource). Clients register with CIMD or DCR,
 * use PKCE S256, and get tokens bound to `${PUBLIC_URL}/mcp` (RFC 8707 / RFC 9728).
 */
export function createProvider(publicUrl: string) {
    return new OAuthProvider<Env>({
        apiRoute: '/mcp',
        apiHandler: {
            // Membership is checked on every request, so suspending or deleting a member cuts
            // off MCP at once, even for grants issued earlier.
            async fetch(request, env, ctx) {
                const props = (ctx as ExecutionContext & { props?: Partial<AuthProps> }).props;
                if (!props?.sub || !(await isActiveMember(env.DB, props.sub))) {
                    return new Response('Membership required', {
                        status: 401,
                        headers: {
                            'WWW-Authenticate': `Bearer error="invalid_token", error_description="Not an active nb2026 member", resource_metadata="${publicUrl}/.well-known/oauth-protected-resource/mcp"`
                        }
                    });
                }
                return mcpHandler.fetch(request);
            }
        },
        defaultHandler: authHandler,
        authorizeEndpoint: '/authorize',
        tokenEndpoint: '/oauth/token',
        clientRegistrationEndpoint: '/oauth/register',
        clientIdMetadataDocumentEnabled: true,
        scopesSupported: [SCOPE, 'offline_access'],
        requiredScopes: [SCOPE],
        resourceMetadata: {
            resource: `${publicUrl}/mcp`,
            authorization_servers: [publicUrl],
            resource_name: 'nb2026 skills'
        }
    });
}
