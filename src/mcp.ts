import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { memorySkillFiles, SkillsExtension } from '@modelcontextprotocol/server/ext/skills';
import * as z from 'zod/v4';

import { skillFiles } from './generated/skills';

// Build the catalog once per isolate (digests, sizes, frontmatter checks);
// each request's server reuses it.
export const skills = await SkillsExtension.load(memorySkillFiles(skillFiles), {
    onWarning: ({ path, message }) => console.warn(`skills: ${path}: ${message}`)
});

const SKILL_SCHEME = 'skill://';

/**
 * Tools that mirror the Skills extension for clients that only speak tools (ChatGPT lists
 * tools to verify a connection and fails on a server that has none). Read-only.
 */
function registerSkillTools(server: McpServer) {
    server.registerTool(
        'list_skills',
        {
            title: 'List skills',
            description:
                'List the Agent Skills this server provides, with each skill\'s name, description and file URIs. Call this first, then read a skill\'s SKILL.md with read_skill_file.',
            annotations: { readOnlyHint: true, openWorldHint: false }
        },
        async () => {
            const list = skills.entries.map(entry => ({
                name: String(entry.frontmatter.name),
                description: String(entry.frontmatter.description),
                uri: entry.uri,
                files: Array.isArray(entry.resources) ? entry.resources.map(file => file.uri) : []
            }));
            return {
                content: [{ type: 'text', text: JSON.stringify(list, null, 2) }],
                structuredContent: { skills: list }
            };
        }
    );

    server.registerTool(
        'read_skill_file',
        {
            title: 'Read skill file',
            description:
                'Read one file of a skill by its skill:// URI, e.g. skill://github-flow/SKILL.md. Start with SKILL.md and follow its instructions; it links supporting files by relative path, which resolve against the skill\'s folder.',
            inputSchema: z.object({
                uri: z.string().describe('A skill:// URI returned by list_skills, e.g. skill://github-flow/SKILL.md')
            }),
            annotations: { readOnlyHint: true, openWorldHint: false }
        },
        async ({ uri }) => {
            const key = uri.startsWith(SKILL_SCHEME) ? uri.slice(SKILL_SCHEME.length) : '';
            const text = Object.hasOwn(skillFiles, key) ? skillFiles[key] : undefined;
            if (typeof text !== 'string') {
                return { isError: true, content: [{ type: 'text', text: `No skill file is served at ${uri}. Call list_skills for valid URIs.` }] };
            }
            return { content: [{ type: 'text', text }] };
        }
    );
}

/** The MCP endpoint itself. It does no auth: index.ts only lets authorized requests reach it. */
export const mcpHandler = createMcpHandler(() => {
    const server = new McpServer({ name: 'nb2026', version: '0.3.0' });
    skills.attach(server);
    registerSkillTools(server);
    return server;
});
