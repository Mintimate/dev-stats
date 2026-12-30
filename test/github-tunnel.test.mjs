import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempDisposableSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createGitHubTunnel, startGitHubTunnels } from '../server/github-tunnel.mjs';

async function fixture(t, status, withAvatar = false) {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'ds-'));
  const path = join(dir.path, 'api.sock');
  const proxy = createServer();
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  const env = {
    GITHUB_CONNECT_PROXY: 'http://127.0.0.1:' + proxy.address().port,
    GITHUB_API_SOCKET: path,
    GITHUB_AVATAR_SOCKET: withAvatar ? join(dir.path, 'avatar.sock') : '',
  };
  const tunnels = startGitHubTunnels(env, 'demo:pass');
  t.after(() => {
    for (const tunnel of tunnels) if (tunnel.server.listening) tunnel.close();
    proxy.close();
    dir.remove();
  });
  await Promise.all(tunnels.map(({ server }) => once(server, 'listening')));
  const received = [];
  const targets = [];
  proxy.on('connect', (req, socket, head) => {
    targets.push(req.url);
    assert.equal(req.headers.host, req.url);
    assert.equal(req.headers['proxy-authorization'], 'Basic ' + Buffer.from('demo:pass').toString('base64'));
    assert.equal(head.length, 0);
    socket.on('data', b => received.push(b));
    socket.on('error', () => socket.destroy());
    socket.write('HTTP/1.1 ' + status + ' Response\r\n\r\n');
    if (status === 200) socket.pipe(socket);
    else socket.end('Private proxy error');
  });
  const client = connect(path);
  t.after(() => client.destroy());
  const health = () => spawnSync(process.execPath, ['server/healthcheck.mjs'], { env }).status;
  return { client, received, targets, env, tunnels, health };
}

test('CONNECT uses a fixed destination, then forwards opaque bytes', {timeout: 4000}, async t => {
  const { client, received, targets, tunnels, health } = await fixture(t, 200);
  assert.equal(tunnels.length, 1);
  const payload = Buffer.from([22, 3, 1, 0, 50, 255]);
  client.write(payload);
  assert.deepEqual((await once(client, 'data'))[0], payload);
  assert.deepEqual(Buffer.concat(received), payload);
  assert.deepEqual(targets, ['api.github.com:443']);
  assert.equal(health(), 0);
});

test('avatar and API sockets use separate fixed destinations and close independently', {timeout: 5000}, async t => {
  const { client, env, tunnels, targets, health } = await fixture(t, 200, true);
  const echo = async (socket, value) => {
    socket.write(value);
    assert.deepEqual((await once(socket, 'data'))[0], value);
  };
  await echo(client, Buffer.from([22, 3, 1, 0, 50, 255]));
  assert.deepEqual(targets, ['api.github.com:443']);
  const avatar = connect(env.GITHUB_AVATAR_SOCKET);
  t.after(() => avatar.destroy());
  // Input resembling a CONNECT request is application data, never a destination.
  await echo(avatar, Buffer.from('CONNECT example.test:443 HTTP/1.1\r\n\r\n'));
  assert.deepEqual(targets, ['api.github.com:443', 'avatars.githubusercontent.com:443']);
  assert.equal(health(), 0);
  const closed = once(avatar, 'close');
  tunnels[1].close();
  await closed;
  assert.equal(existsSync(env.GITHUB_AVATAR_SOCKET), false);
  assert.equal(health(), 1);
  await echo(client, Buffer.from('API still connected'));
  const apiClosed = once(client, 'close');
  tunnels[0].close();
  await apiClosed;
  assert.equal(existsSync(env.GITHUB_API_SOCKET), false);
});

test('rejected CONNECT exchanges no application data or proxy error body', {timeout: 4000}, async t => {
  const { client, received } = await fixture(t, 407);
  const data = [];
  client.on('data', chunk => data.push(chunk));
  client.on('error', () => {});
  const closed = new Promise(resolve => client.once('close', resolve));
  client.write('should not be forwarded');
  await closed;
  assert.equal(data.length + received.length, 0);
});

test('invalid configuration fails without printing credentials', () => {
  for (const endpoint of ['http://user:password@proxy', 'not a URL', 'http://proxy/path']) {
    assert.throws(() => createGitHubTunnel(endpoint, 'demo:pass'),
      {message: 'Invalid GitHub CONNECT proxy configuration'});
  }
  assert.throws(() => createGitHubTunnel('http://proxy', 'demo:pass', 'example.test:443'),
    {message: 'Invalid GitHub CONNECT proxy configuration'});
  assert.throws(() => startGitHubTunnels({
    GITHUB_API_SOCKET: 'api.sock', GITHUB_AVATAR_SOCKET: './api.sock',
  }, 'demo:pass'), /distinct paths/);
});
