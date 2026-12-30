import { statSync } from 'node:fs';
if (process.env.GITHUB_CONNECT_PROXY) {
  // Health checks must not open connections to third-party services.
  if (!statSync(process.env.GITHUB_API_SOCKET).isSocket()) process.exitCode = 1;
} else {
  const response = await fetch('http://127.0.0.1:' + process.env.PORT + '/healthz');
  if (!response.ok || (await response.json()).status !== 'ok') process.exitCode = 1;
}
