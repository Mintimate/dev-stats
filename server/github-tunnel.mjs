// The application negotiates TLS itself. Each listener has one fixed destination
// and never accepts a target host or credentials from its clients.
import { lstatSync, readFileSync, unlinkSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { resolve } from 'node:path';

const targets = new Map([
  ['api', 'api.github.com:443'],
  ['avatar', 'avatars.githubusercontent.com:443'],
]);

export function createGitHubTunnel(proxy, credentials, kind = 'api') {
  const target = targets.get(kind);
  const url = URL.parse(proxy);
  if (!target || url?.protocol !== 'http:' || url.username || url.password || url.pathname !== '/' ||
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
        if (!client.destroyed) console.error('GitHub CONNECT refused', kind, response.statusCode);
        fail();
        return;
      }
      console.log('GitHub CONNECT established', kind);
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

export function startGitHubTunnels(env, credentials) {
  const paths = [['api', env.GITHUB_API_SOCKET]];
  if (!env.GITHUB_API_SOCKET) throw new Error('Missing GITHUB_API_SOCKET');
  if (env.GITHUB_AVATAR_SOCKET) {
    if (resolve(env.GITHUB_AVATAR_SOCKET) === resolve(env.GITHUB_API_SOCKET)) {
      throw new Error('GitHub relay sockets must use distinct paths');
    }
    paths.push(['avatar', env.GITHUB_AVATAR_SOCKET]);
  }
  return paths.map(([kind, path]) => {
    const server = createGitHubTunnel(env.GITHUB_CONNECT_PROXY, credentials, kind);
    const clients = new Set();
    server.on('connection', client => {
      clients.add(client);
      client.once('close', () => clients.delete(client));
    });
    // A hard restart can leave a socket inode in the named volume.
    if (lstatSync(path, { throwIfNoEntry: false })?.isSocket()) unlinkSync(path);
    server.listen(path, () => console.log('GitHub relay ready', kind));
    return {
      server,
      close() {
        // Node unlinks the Unix socket when closing its listener.
        server.close();
        for (const client of clients) client.destroy();
      },
    };
  });
}

if (import.meta.main) {
  const credentials = readFileSync('/run/github-proxy.auth', 'utf8').trimEnd();
  process.umask(0o077);
  const tunnels = startGitHubTunnels(process.env, credentials);
  const shutdown = () => { for (const tunnel of tunnels) tunnel.close(); };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}
