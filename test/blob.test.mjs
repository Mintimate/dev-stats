import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';

const { outputFiles } = await build({
  stdin: {
    contents: `export * from './server/blob.ts';
               export * from './agents/_cache.ts';`,
    resolveDir: process.cwd(),
  },
  bundle: true, platform: 'node', format: 'esm', write: false,
});
const { getStore, closeDatabase, CACHE_STORE_NAME, acquireRefreshLease, acquirePublicAnalysisRateLimit } =
  await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);

function temporaryStore(t) {
  const previous = process.env.DEV_STATS_DATA_DIR;
  const dir = mkdtempSync(join('test', '.blob-'));
  process.env.DEV_STATS_DATA_DIR = dir;
  t.after(() => {
    closeDatabase();
    if (previous === undefined) delete process.env.DEV_STATS_DATA_DIR;
    else process.env.DEV_STATS_DATA_DIR = previous;
    rmSync(dir, { recursive: true });
  });
  return getStore(CACHE_STORE_NAME);
}

test('old public snapshots and ranking tombstones survive restart, isolated by store and literal prefix', async t => {
  const store = temporaryStore(t);
  const key = 'analysis/v1/cnb/A_b/readme.json';
  const stale = { cachedAt: 1, expiresAt: 2, events: ['data: 你好'] };
  await store.setJSON(key, stale);
  await store.setJSON('analysis/v1/cnb/axb/readme.json', {});
  await store.setJSON('leaderboard/items/cnb/a_b.json', { removed: true });
  await store.setJSON('leaderboard/items/cnb/axb.json', { expiresAt: 2 });
  assert.equal(await getStore('another').get(key), null);
  closeDatabase();
  const reopened = getStore(CACHE_STORE_NAME);
  assert.deepEqual(await reopened.get(key, { type: 'json', consistency: 'strong' }), stale);
  assert.deepEqual(await reopened.list({ prefix: 'analysis/v1/cnb/A_b' }), { blobs: [{ key }] });
  assert.equal((await reopened.list({ prefix: 'leaderboard/items/' })).blobs.length, 2);
  await assert.rejects(reopened.setJSON(key, {}, { onlyIfNew: true }), /Precondition/);
  assert.equal(await reopened.get(key), JSON.stringify(stale));
  await reopened.setJSON(key, { newer: true });
  assert.deepEqual(await reopened.get(key, { type: 'json' }), { newer: true });
  await reopened.delete(key);
  await reopened.delete(key);
  assert.equal(await reopened.get(key), null);
});

test('concurrent Agent operations acquire only one refresh lease and one public allowance', async t => {
  temporaryStore(t);
  const stores = Array.from({ length: 12 }, () => getStore(CACHE_STORE_NAME));
  const leases = await Promise.all(stores.map((store, i) =>
    acquireRefreshLease(store, 'github', 'example', 'readme', String(i))));
  assert.equal(leases.filter(r => r.acquired).length, 1);
  assert.equal(new Set(leases.map(r => r.lease.runId)).size, 1);
  const limits = await Promise.all(stores.map(store => acquirePublicAnalysisRateLimit(store, '192.0.2.1')));
  assert.equal(limits.filter(r => r.allowed).length, 1);
});

test('expired temporary records disappear immediately and can be claimed again before cleanup', async t => {
  const store = temporaryStore(t);
  for (const key of ['rate-limits/analysis/a.json', 'refresh-leases/b.json', 'evidence/v1/cnb/c.json']) {
    await store.setJSON(key, { expiresAt: Date.now() - 1 });
    assert.equal(await store.get(key), null);
    assert.deepEqual(await store.list(), { blobs: [] });
    await store.setJSON(key, { expiresAt: Date.now() + 60_000 }, { onlyIfNew: true });
    await assert.rejects(store.setJSON(key, {}, { onlyIfNew: true }), /Precondition/);
    await store.delete(key);
  }
});
