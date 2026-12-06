import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills';
import { afterEach, describe, expect, it } from 'vitest';

import { mcpHandler } from '../src/mcp';

// Route the client's HTTP calls straight into the MCP handler (auth is tested in oauth.test.ts).
const inProcessFetch = async (input: string | URL | Request, init?: RequestInit) => mcpHandler.fetch(new Request(input, init));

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
        expect(entries.map(s => s.uri)).toEqual([
            'skill://github-flow/SKILL.md',
            'skill://jun-chan-consultation/SKILL.md',
            'skill://shiori-chan-consultation/SKILL.md'
        ]);
        for (const entry of entries) {
            expect(entry.uri).toBe(`skill://${entry.frontmatter.name}/SKILL.md`);
            expect(entry.frontmatter.description).toBeTruthy();
        }
    });

    it('reads and verifies SKILL.md and a supporting file', async () => {
        const skills = await connect();
        const { skills: entries } = await skills.list();
        const skill = entries.find(s => s.frontmatter.name === 'github-flow')!;

        const main = await skills.read(skill);
        expect(main.verified).toBe(true);
        expect(main.text).toContain('# GitHub Flow');

        const ref = await skills.read(skill, 'references/pr-checklist.md');
        expect(ref.verified).toBe(true);
        expect(ref.text).toContain('Pull request checklist');
    });

    it('serves every file in every manifest with a matching digest', async () => {
        const skills = await connect();
        const { skills: entries } = await skills.list();
        for (const skill of entries) {
            expect(Array.isArray(skill.resources)).toBe(true);
            const root = skill.uri.slice(0, -'SKILL.md'.length);
            for (const file of skill.resources as { uri: string }[]) {
                const read = await skills.read(skill, file.uri.slice(root.length));
                expect(read.verified, file.uri).toBe(true);
            }
        }
    });
});

describe('skill tools (for clients without the Skills extension)', () => {
    it('lists the tools, with only update_user_profile allowed to write', async () => {
        await connect();
        const { tools } = await client!.listTools();
        expect(tools.map(t => t.name).sort()).toEqual(['get_user_profile', 'list_skills', 'read_skill_file', 'update_user_profile']);
        for (const tool of tools) expect(tool.annotations?.readOnlyHint, tool.name).toBe(tool.name !== 'update_user_profile');
    });

    it('lists skills and reads a SKILL.md and a supporting file through tools', async () => {
        await connect();
        const listed = await client!.callTool({ name: 'list_skills', arguments: {} });
        const names = (listed.structuredContent as { skills: { name: string }[] }).skills.map(s => s.name);
        expect(names).toEqual(['github-flow', 'jun-chan-consultation', 'shiori-chan-consultation']);

        const main = await client!.callTool({ name: 'read_skill_file', arguments: { uri: 'skill://github-flow/SKILL.md' } });
        expect(main.isError).toBeFalsy();
        expect((main.content as { text: string }[])[0]!.text).toContain('# GitHub Flow');

        const ref = await client!.callTool({
            name: 'read_skill_file',
            arguments: { uri: 'skill://github-flow/references/pr-checklist.md' }
        });
        expect((ref.content as { text: string }[])[0]!.text).toContain('Pull request checklist');
    });

    it('returns a tool error for an unknown or non-skill URI', async () => {
        await connect();
        for (const uri of ['skill://nope/SKILL.md', 'file:///etc/passwd', 'skill://constructor']) {
            const result = await client!.callTool({ name: 'read_skill_file', arguments: { uri } });
            expect(result.isError, uri).toBe(true);
        }
    });
});
