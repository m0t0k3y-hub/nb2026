import { OAuthProvider } from '@cloudflare/workers-oauth-provider';

import { authHandler } from './auth-handler';
import type { Env } from './env';
import { mcpHandler } from './mcp';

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
            fetch: request => mcpHandler.fetch(request)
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
