import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills';
import { afterEach, describe, expect, it } from 'vitest';

import worker from '../src/index';

// Route the client's HTTP calls straight into the worker's fetch handler.
const inProcessFetch = (input: string | URL | Request, init?: RequestInit) => worker.fetch(new Request(input, init));

let client: Client | undefined;

async function connect() {
    client = new Client({ name: 'test-client', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), { fetch: inProcessFetch }));
    return new SkillsClient(client);
}

afterEach(async () => {
    await client?.close();
    client = undefined;
});

describe('skills over MCP', () => {
    it('advertises the skills extension', async () => {
        const skills = await connect();
        expect(skills.supported).toBe(true);
    });

    it('lists the bundled skills with valid entries', async () => {
        const skills = await connect();
        const { skills: entries, invalid } = await skills.list();
        expect(invalid).toEqual([]);
        expect(entries.map(s => s.uri)).toEqual(['skill://github-flow/SKILL.md']);
        expect(entries[0]!.frontmatter.name).toBe('github-flow');
    });

    it('reads and verifies SKILL.md and a supporting file', async () => {
        const skills = await connect();
        const { skills: entries } = await skills.list();
        const skill = entries[0]!;

        const main = await skills.read(skill);
        expect(main.verified).toBe(true);
        expect(main.text).toContain('# GitHub Flow');

        const ref = await skills.read(skill, 'references/pr-checklist.md');
        expect(ref.verified).toBe(true);
        expect(ref.text).toContain('Pull request checklist');
    });
});
