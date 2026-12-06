// Just enough of KVNamespace for workers-oauth-provider, kept in memory.
type Entry = { value: string; metadata?: unknown; expiresAt?: number };

export function memoryKV(): KVNamespace {
    const store = new Map<string, Entry>();
    const live = (key: string) => {
        const entry = store.get(key);
        if (entry?.expiresAt && entry.expiresAt <= Date.now()) {
            store.delete(key);
            return undefined;
        }
        return entry;
    };
    const kv = {
        async get(key: string, options?: unknown) {
            const entry = live(key);
            if (!entry) return null;
            const type = typeof options === 'string' ? options : (options as { type?: string } | undefined)?.type;
            return type === 'json' ? JSON.parse(entry.value) : entry.value;
        },
        async getWithMetadata(key: string, options?: unknown) {
            const entry = live(key);
            return { value: entry ? await kv.get(key, options) : null, metadata: entry?.metadata ?? null };
        },
        async put(key: string, value: string, options?: { expirationTtl?: number; expiration?: number; metadata?: unknown }) {
            const expiresAt = options?.expirationTtl
                ? Date.now() + options.expirationTtl * 1000
                : options?.expiration
                  ? options.expiration * 1000
                  : undefined;
            store.set(key, { value: String(value), metadata: options?.metadata, expiresAt });
        },
        async delete(key: string) {
            store.delete(key);
        },
        async list(options?: { prefix?: string; limit?: number; cursor?: string }) {
            const keys = [...store.keys()]
                .filter(name => name.startsWith(options?.prefix ?? '') && live(name))
                .sort()
                .map(name => ({ name, metadata: store.get(name)!.metadata }));
            return { keys, list_complete: true, cacheStatus: null };
        }
    };
    return kv as unknown as KVNamespace;
}
