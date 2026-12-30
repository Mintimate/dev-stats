import { spawn } from 'node:child_process';
import { isIP } from 'node:net';
import { serve, type HttpBindings } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { setTracingDisabled } from '@openai/agents';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { compress } from 'hono/compress';
import { proxy } from 'hono/proxy';
import { CACHE_STORE_NAME } from '../agents/_cache';
import { onRequest as chat } from '../agents/chat';
import { onRequest as leaderboard } from '../agents/leaderboard';
import { onRequest as profile } from '../agents/profile';
import { onRequest as stop } from '../agents/stop';
import { isPrivatePath } from '../scripts/static-file-policy.mjs';
import { getStore } from './blob';
import { configureGitHubTransport } from './github-transport';

configureGitHubTransport(process.env.GITHUB_API_SOCKET);
setTracingDisabled(true);
process.env.OPENAI_AGENTS_DONT_LOG_MODEL_DATA = '1';
process.env.OPENAI_AGENTS_DONT_LOG_TOOL_DATA = '1';
// Fail startup if the persistent volume is missing write permissions.
getStore(CACHE_STORE_NAME);

const app = new Hono<{ Bindings: HttpBindings }>();
const apiOrigin = 'http://127.0.0.1:9000';
const site = process.env.PUBLIC_SITE_URL ? new URL(process.env.PUBLIC_SITE_URL) : null;
const active = new Map<string, AbortController>();
const limit = bodyLimit({ maxSize: 64 * 1024 });
const agentPaths = ['/chat', '/stop', '/profile', '/leaderboard'];

app.use('*', async (c, next) => {
  if (isPrivatePath(c.req.path)) {
    return c.text('Not Found', 404, { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  }
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
});

app.get('/healthz', async c => {
  c.header('Cache-Control', 'no-store');
  const version = process.env.APP_VERSION || 'dev';
  try {
    const response = await fetch(`${apiOrigin}/healthz`, { signal: AbortSignal.timeout(2000), redirect: 'error' });
    if (response.ok && (await response.json()).status === 'ok') return c.json({ status: 'ok', version });
  } catch { /* Go may still be starting. */ }
  return c.json({ status: 'unavailable', version }, 503);
});

app.on('ALL', ['/api', '/api/*'], limit, async c => {
  const url = new URL(c.req.url);
  try {
    // Keep the upstream fixed and let the browser follow OIDC redirects. The
    // proxy preserves individual Set-Cookie values, cache headers and ETags.
    return await proxy(apiOrigin + url.pathname + url.search, {
      raw: c.req.raw,
      redirect: 'manual',
      signal: AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(60_000)]),
      headers: {
        cookie: c.req.header('cookie'),
        'content-type': c.req.header('content-type'),
        'x-forwarded-host': site?.host || url.host,
        'x-forwarded-proto': (site || url).protocol.slice(0, -1),
      },
    });
  } catch {
    return c.json({ error: 'API unavailable' }, 502, { 'Cache-Control': 'no-store' });
  }
});

function abortActiveRun(id: string) {
  const controller = active.get(id);
  if (!controller || controller.signal.aborted) return { aborted: false };
  controller.abort();
  return { aborted: true };
}

app.on('POST', agentPaths, limit, async c => {
  if (c.req.header('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return c.json({ error: 'Content-Type must be application/json' }, 415);
  }
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return c.json({ error: 'A JSON object is required' }, 400);
  }

  const headers = c.req.header();
  const context = { request: { body, headers }, env: process.env };
  if (c.req.path === '/profile') return profile(context);
  if (c.req.path === '/leaderboard') return leaderboard(context);
  if (c.req.path === '/stop') return stop({ ...context, utils: { abortActiveRun } });

  const id = headers['makers-conversation-id'];
  if (!id || !/^[\w.-]{6,128}$/.test(id)) return c.json({ error: 'Invalid makers-conversation-id' }, 400);
  if (active.has(id)) return c.json({ error: 'Conversation already running' }, 409);
  if (active.size >= 32) return c.json({ error: 'Agent is busy' }, 429);

  // Trust only the address appended by the immediate proxy when explicitly enabled.
  const { incoming, outgoing } = c.env;
  const forwarded = process.env.TRUST_PROXY === '1' && headers['x-forwarded-for']?.split(',').at(-1)?.trim();
  headers['eo-connecting-ip'] = forwarded && isIP(forwarded) ? forwarded : incoming.socket.remoteAddress || '';
  delete headers['x-forwarded-for'];
  delete headers['x-forwarded-host'];
  delete headers['x-forwarded-proto'];
  if (outgoing.destroyed) return c.body(null, 400);
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, c.req.raw.signal, AbortSignal.timeout(180_000)]);
  active.set(id, controller);
  // Returning a Response starts the SSE stream. Keep cancellation available until it closes.
  outgoing.once('close', () => active.delete(id));
  return chat({
    conversation_id: id,
    run_id: crypto.randomUUID(),
    request: { body, headers, signal },
    env: process.env,
    waitUntil: promise => { void promise.catch(() => console.error('Background update failed')); },
  });
});
app.on('ALL', agentPaths, c => c.json({ error: 'POST required' }, 405, { Allow: 'POST' }));

app.get('*', compress(), serveStatic({
  root: 'dist',
  rewriteRequestPath: path => path.startsWith('/u/') ? '/index.html' : path,
}));

const api = spawn(process.env.API_BINARY || '/app/bin/api', {
  env: { ...process.env, API_BIND_HOST: '127.0.0.1', PORT: '9000' },
  stdio: ['ignore', 'inherit', 'inherit'],
});
const server = serve({
  fetch: app.fetch,
  port: Number(process.env.PORT || 8080),
  hostname: process.env.BIND_HOST || '0.0.0.0',
  overrideGlobalObjects: false,
}, info => console.log(`DevStats listening on port ${info.port}`));

let stopping = false;
function shutdown(code: number) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const controller of active.values()) controller.abort();
  server.close(() => api.kill('SIGTERM'));
  setTimeout(() => {
    api.kill('SIGKILL');
    process.exit(code);
  }, 8000).unref();
}
process.once('SIGTERM', () => shutdown(0));
process.once('SIGINT', () => shutdown(0));
server.once('error', error => { console.error(error.message); shutdown(1); });
api.once('error', error => { console.error(error.message); shutdown(1); });
api.once('exit', () => {
  if (!stopping) {
    console.error('Go API exited unexpectedly');
    shutdown(1);
  }
});
