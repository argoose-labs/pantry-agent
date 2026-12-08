import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { createService, type Env } from './service';
import { registerTools } from './tools';

/** Constant-time comparison so the token can't be guessed byte by byte. */
function sameToken(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function authorized(request: Request, url: URL, env: Env): boolean {
  // Claude custom connectors take a URL, so the token can live in the path: /mcp/<token>.
  const fromPath = url.pathname.split('/')[2] ?? '';
  const fromHeader = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? '';
  return sameToken(fromPath, env.MCP_TOKEN) || sameToken(fromHeader, env.MCP_TOKEN);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/health') return new Response('ok');
    if (!url.pathname.startsWith('/mcp')) return new Response('Not found', { status: 404 });
    if (!authorized(request, url, env)) return new Response('Unauthorized', { status: 401 });

    // Stateless: a fresh server per request, nothing kept in memory between calls.
    const server = new McpServer({ name: 'pantry-agent', version: '0.1.0' });
    registerTools(server, createService(env));
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    return transport.handleRequest(request);
  },

  // Cron (see wrangler.toml): every night deduct what the diet says was eaten today.
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(createService(env).applyDietConsumption().then((r) => console.log('diet consumption', r)));
  },
} satisfies ExportedHandler<Env>;
