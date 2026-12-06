import type { Env } from './env';
import { createProvider } from './provider';

// The resource URL comes from env, so build the provider on first request (once per isolate).
let provider: { url: string; instance: ReturnType<typeof createProvider> } | undefined;

export default {
    fetch(request, env, ctx) {
        if (!env.PUBLIC_URL) return new Response('PUBLIC_URL is not configured', { status: 500 });
        if (provider?.url !== env.PUBLIC_URL) provider = { url: env.PUBLIC_URL, instance: createProvider(env.PUBLIC_URL) };
        return provider.instance.fetch(request, env, ctx);
    }
} satisfies ExportedHandler<Env>;
