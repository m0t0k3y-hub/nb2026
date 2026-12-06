// Node stand-in for the `cloudflare:workers` module, which only exists in workerd.
export class WorkerEntrypoint<Env = unknown> {
    constructor(
        protected ctx: unknown,
        protected env: Env
    ) {}
}
