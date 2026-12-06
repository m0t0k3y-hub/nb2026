import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { memorySkillFiles, SkillsExtension } from '@modelcontextprotocol/server/ext/skills';

import { skillFiles } from './generated/skills';

// Build the catalog once per isolate (digests, sizes, frontmatter checks);
// each request's server reuses it.
const skills = await SkillsExtension.load(memorySkillFiles(skillFiles), {
    onWarning: ({ path, message }) => console.warn(`skills: ${path}: ${message}`)
});

const handler = createMcpHandler(() => {
    const server = new McpServer({ name: 'nb2026', version: '0.1.0' });
    skills.attach(server);
    return server;
});

export default handler;
