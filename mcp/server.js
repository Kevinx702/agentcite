#!/usr/bin/env node
// AgentCite MCP server — exposes one tool, `get_citations`, that any MCP client
// (Claude, Cursor, Codex) can install. Thin stdio client over the hosted API, so
// users get verified citations without running openAlex logic locally.
//
// Config (in the client's MCP settings):
//   command: npx, args: ["-y", "agentcite-mcp"]   (after npm publish)
//   or       command: node, args: ["/path/to/agentcite/mcp/server.js"]
//   env: AGENTCITE_API_KEY (optional, Pro tier), AGENTCITE_BASE (optional)

const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { z } = require('zod');

const BASE = process.env.AGENTCITE_BASE || 'https://agentcite-api.vercel.app';
const API_KEY = process.env.AGENTCITE_API_KEY || null;

const server = new McpServer({ name: 'agentcite', version: '0.1.0' });

server.tool(
  'get_citations',
  'Return real, DOI-backed peer-reviewed citations for a topic (never fabricated). ' +
    'Use to ground AI-written content in verifiable sources. Returns works with title, ' +
    'authors, year, DOI, citation count, venue, plus a ready-to-paste markdown block.',
  {
    topic: z.string().describe('the subject to find citations for, e.g. "red light therapy hair growth"'),
    n: z.number().int().min(1).max(50).optional().describe('how many citations (default 5)'),
    since: z.number().int().optional().describe('earliest publication year, e.g. 2015'),
  },
  async ({ topic, n, since }) => {
    const u = new URL(BASE + '/api/cite');
    u.searchParams.set('topic', topic);
    if (n) u.searchParams.set('n', String(n));
    if (since) u.searchParams.set('since', String(since));
    const headers = { 'User-Agent': 'AgentCite-MCP/0.1' };
    if (API_KEY) headers['X-API-Key'] = API_KEY;
    const r = await fetch(u, { headers });
    const body = await r.json();
    if (!r.ok) {
      return { isError: true, content: [{ type: 'text', text: `AgentCite error ${r.status}: ${body.detail || body.error || 'unknown'}` }] };
    }
    return { content: [{ type: 'text', text: body.markdown + '\n\n```json\n' + JSON.stringify(body.works, null, 2) + '\n```' }] };
  }
);

(async () => {
  const transport = new StdioServerTransport();
  await server.connect(transport);
})().catch((e) => { console.error('agentcite-mcp failed:', e.message); process.exit(1); });
