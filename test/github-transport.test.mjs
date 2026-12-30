import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempDisposableSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { createServer } from 'node:tls';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { getGlobalDispatcher, MockAgent, setGlobalDispatcher } from 'undici';

test('bundled Node fetch uses the GitHub socket only for the HTTPS API origin', async t => {
  const dir = mkdtempDisposableSync(join('test', '.transport-'));
  t.after(() => dir.remove());
  const outfile = join(dir.path, 'transport.cjs');
  await build({
    entryPoints: ['server/github-transport.ts'], outfile,
    bundle: true, platform: 'node', format: 'cjs', target: 'node24',
  });
  const { configureGitHubTransport } = (await import(pathToFileURL(outfile))).default;
  const previous = getGlobalDispatcher();
  const direct = new MockAgent();
  direct.disableNetConnect();
  setGlobalDispatcher(direct);
  t.after(async () => { setGlobalDispatcher(previous); await direct.close(); });
  configureGitHubTransport('');
  assert.equal(getGlobalDispatcher(), direct);

  const socketPath = join(dir.path, 'api.sock');
  const names = [];
  // Deliberately reject the ClientHello after observing SNI, without needing a
  // private key or disabling verification. No request may fall back to TCP.
  const server = createServer({
    SNICallback(name, callback) {
      names.push(name);
      callback(new Error('Untrusted test endpoint'));
    },
  });
  server.listen(socketPath);
  await once(server, 'listening');
  t.after(() => server.close());
  const pool = configureGitHubTransport(socketPath);
  t.after(() => pool.destroy());

  for (const origin of [
    'http://api.github.com', 'https://api.github.com:8443', 'https://api.github.com.example',
    'https://github.com', 'https://cnb.cool', 'http://127.0.0.1:9000',
  ]) {
    direct.get(origin).intercept({ path: '/probe' }).reply(200, 'direct');
    assert.equal(await (await fetch(origin + '/probe')).text(), 'direct');
  }
  assert.deepEqual(names, []);
  direct.get('https://api.github.com').intercept({ path: '/probe' }).reply(200, 'unexpected fallback');
  direct.get('https://example.test').intercept({ path: '/redirect' }).reply(302, '', {
    headers: { location: 'https://api.github.com/probe' },
  });
  await assert.rejects(fetch('https://api.github.com:443/probe'));
  await assert.rejects(fetch('https://example.test/redirect'));
  assert.deepEqual(names, ['api.github.com', 'api.github.com']);
});
