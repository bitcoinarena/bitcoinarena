// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4758 - wf20 d1-outsider-installer-2 (a way around the #1377 fix, audit 2 #1204 INSTALLER-DOORS-8): GET /update-stage is an open door on every
// guardian seat. #1377 said "each GET also makes the seat send a signed GET /release to every fellow" (a DoS amplifier) and fixed it with
// (1) a version that is not a release NAME is refused and (2) the last decision for a release is answered again for 60 s. But any string
// shaped like 2026.<minor>.<patch>[.<n>] passes the name check, and the 60 s memory is per version: a stranger who names a fresh made-up
// release on each ask (2026.9.1, 2026.9.2, ...) makes the guardian seat send a nonce-signed GET /release to EVERY fellow guardian per ask -
// each of which then probes its own Fedimint guardian's admin API (#1380 guardianAnswers) and signs with its node key. One stranger request,
// n - 1 outbound reads and n - 1 guardian probes, unthrottled.
// Drives server.js's own /update-stage route body (extracted, as audit-gossip-r2-1 drives gatherSeatings).
// Safe behaviour asserted: 50 asks naming 50 different made-up release names within a minute cost the fellows a bounded number of reads
// (here at most two decisions' worth), not one decision per made-up name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { stageDecision, createStageBook, verifiedAnswer } from '../src/update-stage.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const src = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
const start = src.indexOf("if (req.method === 'GET' && url.pathname === '/update-stage') {");
assert.ok(start > 0, 'the /update-stage door found in server.js');
const endMark = 'return answer(body);\n      }';
const end = src.indexOf(endMark, start) + endMark.length;
const body = src.slice(start, end);
const NAMES = ['req', 'res', 'url', 'text', 'CORS', 'stageAsked', 'ownGuardianSeat', 'reserveGuardians', 'randomBytes', 'fetch', 'toHex', 'stageBook', 'createStageBook', 'round', 'stageDecision', 'schnorrVerify', 'stageFresh', 'releaseHere', 'latestReleaseFor', 'jsonUpTo', 'verifiedAnswer'];
const door = new Function(...NAMES, `return (async () => { ${body}\n return 'not this door'; })();`);

test('GET /update-stage: made-up release names do not each cost a signed GET /release at every fellow guardian', async () => {
  const me = new Uint8Array(32).fill(1);
  const fellows = Array.from({ length: 6 }, (_, i) => new Uint8Array(32).fill(2 + i));
  const peers = fellows.map((_, i) => `https://fellow${i}.example`);
  let outbound = 0;
  const fetchStub = async () => { outbound++; return { ok: true, json: async () => ({ node: 'x', version: '2026.2.0' }) }; };
  const stageAsked = new Map();
  const stageFresh = [];
  const releaseHere = () => ({ version: '2026.2.0' });
  const latestReleaseFor = async () => ({ latest: { version: '2026.2.1' } });
  const jsonUpTo = async (r) => r.json();
  const db = { exec: () => {}, prepare: () => ({ get: () => undefined, run: () => {} }) };
  const round = { pubkey: me, db };
  const ownGuardianSeat = () => ({ federation: 'ff'.repeat(32), peerKey: 'aa' });
  const reserveGuardians = () => ({ ['ff'.repeat(32)]: { members: [me, ...fellows], peers } });
  const text = (res, code, t) => { res.code = code; res.out = t; };
  const ask = (version) => {
    const res = { writeHead(c) { this.code = c; }, end(b) { this.out = b; } };
    const url = new URL(`http://seat.example/update-stage?version=${encodeURIComponent(version)}`);
    return door({ method: 'GET' }, res, url, text, {}, stageAsked, ownGuardianSeat, reserveGuardians, randomBytes, fetchStub, toHex, null,
      createStageBook, round, stageDecision, () => false, stageFresh, releaseHere, latestReleaseFor, jsonUpTo, verifiedAnswer).then(() => res);
  };
  // a junk word is refused (the #1377 fix holds for that)
  const junk = await ask('x');
  assert.equal(junk.code, 400);
  assert.equal(outbound, 0);
  // the same made-up release asked again within 60 s is answered from memory (also #1377)
  await ask('2026.9.1'); await ask('2026.9.1');
  assert.equal(outbound, fellows.length);
  // the stranger names a fresh made-up release at each ask
  for (let i = 2; i <= 50; i++) await ask(`2026.9.${i}`);
  console.log(`50 stranger asks with made-up release names -> ${outbound} signed GET /release sent to fellow guardians (${fellows.length} fellows)`);
  assert.ok(outbound <= 2 * fellows.length,
    `${outbound} outbound GET /release (each a guardian probe and a signature at the fellow) for 50 stranger asks: one decision per made-up release name`);
  // the release this node knows is on offer (its verified newest) and its own running version are still decided past the ration
  const before = outbound;
  const offer = await ask('2026.2.1');
  assert.equal(outbound, before + fellows.length, 'the release on offer is still decided');
  assert.equal(JSON.parse(offer.out).members, 7);
  // a flood of asks for the release on offer, all at once, makes at most one decision a minute
  await Promise.all(Array.from({ length: 20 }, () => ask('2026.2.0')));
  assert.equal(outbound, before + 2 * fellows.length, 'concurrent asks for one release make one decision');
});

test('a release candidate is a release name: a guardian\'s updater gets a decision for it, junk behind it still names none', { timeout: 60000 }, async () => {
  const [{ serve }, { openStore }, { opts }, { stageOf }] = await Promise.all([import('../src/server.js'), import('../src/store.js'), import('./window-fixture.js'), import('../../arena-installer/src/auto-update.js')]);
  const d = await serve(openStore(':memory:'), { port: 0, ...opts });
  try {
    for (const v of ['2026.2.0', '2026.2.0-rc1', '2026.2.0-rc.6', '2026.2.0.1-rc12']) assert.equal((await stageOf({ port: d.port }, v)).go, true, v);
    for (const v of ['2026.2.0-rc', '2026.2.0-rc12345', '2026.2.0-beta1', '2026.2.0-rc1-x', '2026.2.0-rc1.2']) {
      const r = await fetch(`http://127.0.0.1:${d.port}/update-stage?version=${v}`);
      assert.equal(r.status, 400, v); await r.text();
    }
  } finally { await d.close(); }
});
