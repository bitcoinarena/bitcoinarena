// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// The release channel's Worker asks the release project first for /release/, and the site for everything else and for what that project does not hold.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../../../deploy/release-channel/worker.js';

const SITE = 'https://bitcoin-arena-site.pages.dev', REL = 'https://bitcoin-arena-release.pages.dev';
async function ask(path, held, init = {}, host = 'testnet.bitcoinarena.io') {
  const asked = [], was = globalThis.fetch;
  globalThis.fetch = async (r) => { const u = String(r); asked.push(u); const b = held[u]; if (b instanceof Error) throw b; return b === undefined ? new Response('no', { status: 404 }) : new Response(b); };
  try { const r = await worker.fetch(new Request(`https://${host}${path}`, init), {}); return { asked, status: r.status, body: await r.text() }; } finally { globalThis.fetch = was; }
}
test('the newest latest.json comes from the release project', async () => {
  const r = await ask('/release/latest.json', { [`${REL}/release/latest.json`]: 'new', [`${SITE}/release/latest.json`]: 'old' });
  assert.deepEqual([r.body, r.asked], ['new', [`${REL}/release/latest.json`]]);
});
test('a release that project does not hold, or a project that does not answer: from the site, as before', async () => {
  const at = '/release/u/abc/v1/SHA256SUMS';
  assert.equal((await ask(at, { [SITE + at]: 'old' })).body, 'old');
  assert.equal((await ask(at, { [REL + at]: new Error('down'), [SITE + at]: 'old' })).body, 'old');
  assert.equal((await ask(at, {})).status, 404);
});
test('an installed node on the old domain reads the same release, without a redirect', async () => {
  const r = await ask('/release/latest.json', { [`${REL}/release/latest.json`]: 'new' }, {}, 'testnet.bitcoin-arena.io');
  assert.deepEqual([r.status, r.body], [200, 'new']);
});
test('everything else never asks the release project', async () => {
  const r = await ask('/owner/', { [`${SITE}/owner/`]: 'owner' });
  assert.equal(r.body, 'owner'); assert.ok(r.asked.every((u) => u.startsWith(SITE)));
});
