// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7945: the health watcher reads every seat's ARENA_REQUIRE_CENSUS_DEAL_PROOF from GET /census-key and alerts when they differ or one is missing, days before the epoch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config, pass } from '../tools/health-watcher.mjs';

const CFG = config({ HW_STATE: '/nonexistent/hw.json' }, []);
const SEATS = [...CFG.testHost, ...CFG.mac];

/** `shows(i)`: seat i's dealProof, undefined for a seat on older code, null for one that runs no census key. Answers the messages of `rounds` passes about it. */
async function said(shows, rounds = 4) {
  let now = Date.UTC(2026, 11, 30, 12, 5, 50), state = {};
  const posts = [], io = {
    now: () => now, loadavg: async () => [1, 1, 1], units: async () => ({}), post: async (text) => { posts.push(text); },
    identity: async (base) => ({ ok: true, key: String(SEATS.indexOf(base) + 10).repeat(32) }),
    get: async (base, path) => {
      if (path === '/duty') return { ok: true, body: { days: [] } };
      if (path === '/rounds?next=8') return { ok: true, body: { games: [], rounds: [] } };
      if (path === '/pending') return { ok: true, body: { tip: now, txs: [] } };
      const p = path === '/census-key' ? shows(SEATS.indexOf(base)) : null;
      return p === null ? { ok: false, why: 'HTTP 404' } : { ok: true, body: { run: null, ...(p ? { dealProof: p } : {}) } };
    },
  };
  for (let i = 0; i < rounds; i++) { state = (await pass(io, CFG, state)).state; now += 180000; }
  return posts.filter((p) => /CENSUS_DEAL_PROOF|census key/.test(p));
}
const has = (from) => ({ from, unread: false, form: 'before', sitsOut: null });

test('#7945 one number everywhere, or none anywhere: nothing is said', async () => {
  assert.deepEqual(await said(() => has(1174)), []);
  assert.deepEqual(await said(() => has(null)), []);
  assert.deepEqual(await said((i) => (i === 2 ? null : has(1174))), [], 'a seat without a census key is no holder');
});

for (const [what, one, words] of [['another number', has(1175), /number 1175/], ['no number', has(null), /NO NUMBER \(missing\)/], ['older code, which shows none', undefined, /NO NUMBER \(missing\)/]]) {
  test(`#7945 one seat with ${what}: an alert that names it`, async () => {
    const posts = await said((i) => (i === 3 ? one : has(1174)));
    assert.equal(posts.length, 1);
    assert.match(posts[0], words);
    assert.match(posts[0], /different or missing/);
  });
}

test('#7945 a seat that sits the epoch out is said', async () => {
  const posts = await said((i) => (i === 3 ? { from: 1174, unread: false, form: null, sitsOut: 1174 } : has(1174)));
  assert.equal(posts.length, 1);
  assert.match(posts[0], /epoch 1174/);
});
