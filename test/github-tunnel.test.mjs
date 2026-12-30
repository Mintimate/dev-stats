import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempDisposableSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createGitHubTunnel } from '../server/github-tunnel.mjs';

async function fixture(t, status) {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'ds-'));
  const path = join(dir.path, 'api.sock');
  const proxy = createServer();
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  const relay = createGitHubTunnel('http://127.0.0.1:' + proxy.address().port, 'demo:pass');
  relay.listen(path);
  await once(relay, 'listening');
  const received = [];
  proxy.on('connect', (req, socket, head) => {
    assert.equal(req.url, 'api.github.com:443');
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
  t.after(() => { client.destroy(); relay.close(); proxy.close(); dir.remove(); });
  return { client, received };
}

test('CONNECT uses a fixed destination, then forwards opaque bytes', {timeout: 4000}, async t => {
  const { client, received } = await fixture(t, 200);
  const payload = Buffer.from([22, 3, 1, 0, 50, 255]);
  client.write(payload);
  assert.deepEqual((await once(client, 'data'))[0], payload);
  assert.deepEqual(Buffer.concat(received), payload);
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
});
