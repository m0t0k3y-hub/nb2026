import { OAuthProvider } from '@cloudflare/workers-oauth-provider';

import { authHandler } from './auth-handler';
import type { AuthProps, Env } from './env';
import { type MemberContext, mcpHandler } from './mcp';
import { memberForMcp, updateProfileFields } from './profiles';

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
                const { props, auth } = ctx as ExecutionContext & {
                    props?: Partial<AuthProps>;
                    auth?: { token: string; clientId?: string; scope: string[]; expiresAt?: number };
                };
                const member = props?.sub ? await memberForMcp(env.DB, props.sub) : undefined;
                if (!props?.sub || !member?.active) {
                    return new Response('Membership required', {
                        status: 401,
                        headers: {
                            'WWW-Authenticate': `Bearer error="invalid_token", error_description="Not an active nb2026 member", resource_metadata="${publicUrl}/.well-known/oauth-protected-resource/mcp"`
                        }
                    });
                }
                const sub = props.sub;
                const extra: MemberContext = {
                    sub,
                    sharedProfile: member.sharedProfile,
                    updateProfile: fields => updateProfileFields(env.DB, sub, fields),
                    profileUrl: `${publicUrl}/profile`
                };
                return mcpHandler.fetch(request, {
                    authInfo: {
                        token: auth?.token ?? '',
                        clientId: auth?.clientId ?? '',
                        scopes: auth?.scope ?? [],
                        expiresAt: auth?.expiresAt,
                        extra: extra as unknown as Record<string, unknown>
                    }
                });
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
