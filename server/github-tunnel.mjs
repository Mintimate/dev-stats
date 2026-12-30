// The application negotiates TLS itself. The relay can only open one fixed
// destination and never accepts a target host or credentials from its clients.
import { lstatSync, readFileSync, unlinkSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';

const target = 'api.github.com:443';

export function createGitHubTunnel(proxy, credentials) {
  const url = URL.parse(proxy);
  if (url?.protocol !== 'http:' || url.username || url.password || url.pathname !== '/' ||
      url.search || url.hash || !/^[^:\r\n]+:[^\r\n]+$/.test(credentials)) {
    throw new Error('Invalid GitHub CONNECT proxy configuration');
  }
  const authorization = 'Basic ' + Buffer.from(credentials).toString('base64');
  const server = createServer({ pauseOnConnect: true }, client => {
    const connect = request({
      hostname: url.hostname,
      port: url.port || 80,
      agent: false,
      method: 'CONNECT',
      path: target,
      headers: { Host: target, 'Proxy-Authorization': authorization },
    });
    const timeout = setTimeout(() => connect.destroy(), 8_000);
    const fail = () => {
      clearTimeout(timeout);
      client.destroy();
    };
    client.on('error', fail);
    client.on('close', () => {
      clearTimeout(timeout);
      connect.destroy();
    });
    connect.on('error', fail);
    connect.once('connect', (response, upstream, head) => {
      clearTimeout(timeout);
      if (client.destroyed || response.statusCode !== 200) {
        upstream.destroy();
        if (!client.destroyed) console.error('GitHub CONNECT refused', response.statusCode);
        fail();
        return;
      }
      console.log('GitHub CONNECT established');
      client.once('close', () => upstream.destroy());
      upstream.on('error', fail);
      upstream.once('close', fail);
      upstream.setTimeout(90_000, () => upstream.destroy());
      if (head.length) client.write(head);
      client.pipe(upstream).pipe(client);
    });
    connect.end();
  });
  server.maxConnections = 128;
  return server;
}

if (import.meta.main) {
  const path = process.env.GITHUB_API_SOCKET;
  if (!path) throw new Error('Missing GITHUB_API_SOCKET');
  const credentials = readFileSync('/run/github-proxy.auth', 'utf8').trimEnd();
  const tunnel = createGitHubTunnel(process.env.GITHUB_CONNECT_PROXY, credentials);
  // A hard restart can leave a socket inode in the named volume.
  if (lstatSync(path, { throwIfNoEntry: false })?.isSocket()) unlinkSync(path);
  process.umask(0o077);
  tunnel.listen(path, () => console.log('GitHub relay ready'));
  process.once('SIGTERM', () => tunnel.close());
}
