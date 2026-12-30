const apiOrigin = 'https://api.github.com';

export function configureGitHubTransport(socketPath?: string) {
  if (!socketPath) return;

  // Load Undici only on opt-in so a normal container retains Node's own dispatcher.
  const { getGlobalDispatcher, Pool, setGlobalDispatcher }: typeof import('undici') = require('undici');
  const pool = new Pool(apiOrigin, {
    socketPath,
    // The socket carries raw TCP. This process still authenticates GitHub via TLS.
    connect: { servername: 'api.github.com', rejectUnauthorized: true },
  });
  const previous = getGlobalDispatcher();
  // Native fetch dispatches each redirect separately. Leave every other origin
  // (including an alternate scheme or port) with the original dispatcher.
  setGlobalDispatcher(previous.compose(dispatch => (options, handler) => {
    if (options.origin && new URL(options.origin).origin === apiOrigin) {
      return pool.dispatch(options, handler);
    }
    return dispatch(options, handler);
  }));
  return pool;
}
