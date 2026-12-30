import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempDisposableSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

test('DevStats container entrypoint', { timeout: 20_000 }, async t => {
  const data = mkdtempDisposableSync(join(tmpdir(), 'dev-stats-'));
  t.after(() => data.remove());
  const oidc = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      issuer, authorization_endpoint: issuer + '/authorize',
      token_endpoint: issuer + '/token', jwks_uri: issuer + '/keys',
    }));
  });
  oidc.listen(0, '127.0.0.1');
  await once(oidc, 'listening');
  const issuer = 'http://127.0.0.1:' + oidc.address().port;
  t.after(() => { oidc.close(); oidc.closeAllConnections(); });

  // Leave external profile lookups pending until /stop aborts them. No live
  // GitHub, CNB, model or identity provider credentials are needed for this test.
  const stub = function () {
    const localFetch = globalThis.fetch;
    globalThis.fetch = (url, options) => {
      if (new URL(url.url || url).hostname === '127.0.0.1') return localFetch(url, options);
      return new Promise((_, reject) => {
        const signal = options.signal;
        signal.throwIfAborted();
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    };
  };
  const preload = 'data:text/javascript,' + encodeURIComponent('(' + stub + ')()');
  const server = spawn(process.execPath, ['--import', preload, 'dist-runtime/server.cjs'], {
    stdio: ['ignore', 'pipe', 'inherit'],
    env: {
      BIND_HOST: '127.0.0.1', PORT: '0', NODE_ENV: 'production', APP_VERSION: 'test',
      API_BINARY: resolve(process.env.API_BINARY || 'dist-runtime/api'), DEV_STATS_DATA_DIR: data.path,
      TRUST_PROXY: '1', PUBLIC_SITE_URL: 'https://example.test',
      AI_GATEWAY_API_KEY: 'test', AI_GATEWAY_BASE_URL: issuer,
      TDP_OIDC_CLIENT_ID: 'test', TDP_OIDC_CLIENT_SECRET: 'test',
      TDP_OIDC_COOKIE_SECRET: 'a'.repeat(32), TDP_OIDC_ISSUER: issuer,
    },
  });
  const exit = once(server, 'exit');
  t.after(async () => { server.kill(); await exit; });
  const [line] = await Promise.race([once(server.stdout, 'data'), exit]);
  const port = String(line).match(/listening on port (\d+)/)?.[1];
  assert.ok(port, 'Node failed to start: ' + line);
  const request = (path, init) => fetch('http://127.0.0.1:' + port + path, init);
  const post = (path, body, headers) => request(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  for (let i = 0; i < 50; i++) {
    if ((await request('/healthz')).ok) break;
    await delay(100);
  }
  assert.deepEqual(await (await request('/healthz')).json(), { status: 'ok', version: 'test' });

  await t.test('only public assets and profile rewrites are served', async () => {
    const page = await (await request('/')).text();
    assert.match(page, /<html/i);
    assert.equal(await (await request('/u/github/Example')).text(), page);
    assert.equal((await request('/favicon.svg', { method: 'HEAD' })).status, 200);
    for (const path of ['/%252eenv', '/u/github/.env', '/package.json', '/data/dev-stats.sqlite', '/dist-runtime/server.cjs']) {
      assert.equal((await request(path)).status, 404, path);
    }
  });

  await t.test('Go card endpoint, OIDC cookies and redirects', async () => {
    const card = await request('/api');
    assert.match(card.headers.get('content-type'), /image\/svg/);
    assert.match(await card.text(), /Missing username/);
    assert.deepEqual(await (await request('/api/auth/tdp/status')).json(), { configured: true });
    const start = await request('/api/auth/tdp/start?return_to=%2F%23agent', { redirect: 'manual' });
    assert.equal(start.status, 302);
    const auth = new URL(start.headers.get('location'));
    assert.equal(auth.searchParams.get('redirect_uri'), 'https://example.test/api/auth/tdp/callback');
    const cookies = start.headers.getSetCookie();
    assert.equal(cookies.length, 2);
    const flow = cookies.find(cookie => cookie.startsWith('devstats_tdp_oidc_flow='));
    assert.match(flow, /HttpOnly/);
    const callback = await request('/api/auth/tdp/callback?error=access_denied&state=' + auth.searchParams.get('state'), {
      headers: { Cookie: flow.split(';')[0] }, redirect: 'manual',
    });
    assert.equal(callback.status, 302);
    assert.equal(callback.headers.get('location'), '/?tdp_oidc=cancelled#agent');
  });

  await t.test('Agent JSON validation, persistent profiles, rankings and streamed replay', async () => {
    assert.equal((await request('/chat')).status, 405);
    assert.equal((await post('/chat', {})).status, 400);
    assert.equal((await post('/profile', { username: 'x'.repeat(65_536) })).status, 413);
    const state = { platform: 'cnb', username: 'Example' };
    assert.equal((await (await post('/profile', state)).json()).found, false);
    const db = new DatabaseSync(join(data.path, 'dev-stats.sqlite'));
    const events = ['data: {"type":"readme_draft","markdown":"Hello","score":95}\n\n'];
    db.prepare('INSERT INTO blobs(store,key,value) VALUES(?,?,?)').run(
      'stats-agent-analysis-cache', 'analysis/v1/cnb/Example/readme.json', JSON.stringify({ events, cachedAt: Date.now() }),
    );
    db.close();
    const replay = await post('/chat', { message: 'test', state }, { 'makers-conversation-id': crypto.randomUUID() });
    assert.match(replay.headers.get('content-type'), /text\/event-stream/);
    assert.match(await replay.text(), /cache_hit.*readme_draft.*\[DONE\]/s);
    assert.equal((await (await post('/profile', state)).json()).found, true);
    assert.equal((await (await post('/leaderboard', {})).json()).leaderboard[0].username, 'Example');
  });

  await t.test('active SSE requests can be stopped and client-supplied IPs cannot bypass limits', async () => {
    const id = crypto.randomUUID();
    const body = { message: 'test', state: { platform: 'github', username: 'Example' } };
    const headers = { 'makers-conversation-id': id, 'x-forwarded-for': '192.0.2.1, 198.51.100.1' };
    const response = await post('/chat', body, headers);
    assert.match(response.headers.get('content-type'), /text\/event-stream/);
    assert.equal((await post('/chat', body, headers)).status, 409);
    assert.equal((await (await post('/stop', { conversation_id: id })).json()).aborted, true);
    assert.match(await response.text(), /model_ready/);
    assert.equal((await post('/chat', body, {
      'makers-conversation-id': crypto.randomUUID(), 'eo-connecting-ip': '192.0.2.2',
      'x-forwarded-for': '192.0.2.3, 198.51.100.1',
    })).status, 429);
  });

  server.kill('SIGTERM');
  assert.deepEqual(await exit, [0, null]);
});
