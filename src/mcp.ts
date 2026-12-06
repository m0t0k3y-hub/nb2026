import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { memorySkillFiles, SkillsExtension } from '@modelcontextprotocol/server/ext/skills';

import { skillFiles } from './generated/skills';

// Build the catalog once per isolate (digests, sizes, frontmatter checks);
// each request's server reuses it.
const skills = await SkillsExtension.load(memorySkillFiles(skillFiles), {
    onWarning: ({ path, message }) => console.warn(`skills: ${path}: ${message}`)
});

/** The MCP endpoint itself. It does no auth: index.ts only lets authorized requests reach it. */
export const mcpHandler = createMcpHandler(() => {
    const server = new McpServer({ name: 'nb2026', version: '0.2.0' });
    skills.attach(server);
    return server;
});
