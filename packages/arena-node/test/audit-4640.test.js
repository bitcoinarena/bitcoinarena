// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4640 (audit wf20 d0-seat-hosting 2): anyone's GET /hosting/test at a census node spends that node's daily probe asks (PROBE_PER_KEY_DAY = 2) at an
// honest subject, so the same node, drawn as the subject's prober, gets 429 at its slot and gives no attest that day.
// SAFE BEHAVIOUR: a "Test now" run that nobody but the subject asked for (here: a stranger's GET /hosting/test naming the subject) never
// takes away the drawn prober's daily test of that subject - the prober's own test in its slot is answered (passed), not refused 429.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { runHostingTest } from '../src/hosting-test.js';
import { signHostingProbeAsk, checkHostingProbeAsk } from '../../arena-protocol/src/hosting-standing.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { signAddressAnnouncement } from '../../arena-protocol/src/address-announcement.js';
import { TALLY_CORE } from './plugins/tally/index.js';
import { TALLY_RUN_TICKS } from './plugins/tally/core.js';
import { testGame } from './plugins/sign.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };

function hostedGame() {
  const dir = mkdtempSync(join(tmpdir(), 'audit-4640-'));
  const client = Buffer.from('<!doctype html><title>hosted wf20</title>');
  writeFileSync(join(dir, 'client.html'), client);
  const g = testGame({ name: 'audit-4640', cores: new Map([[TALLY_CORE.hash, TALLY_CORE]]), runTicksMax: TALLY_RUN_TICKS, clients: [fromHex(sha(client))] });
  return { ...g, clientUrls: [pathToFileURL(join(dir, 'client.html')).href], clientHash: sha(client) };
}

test('a stranger\'s GET /hosting/test runs do not use up the drawn prober\'s daily probe of an honest node', async () => {
  const reg = hostedGame();
  const holderOf = () => ({ book: null, dayMs: 86400000, verdict() { return { ok: false, notYet: true }; } });
  // P: an honest census node, drawn today as one of the victim's nine probers
  const P = await serve(openStore(), { plugins: [reg], port: 0, chain: 'bitcoin-regtest', hosting: { holder: holderOf(), dayMs: 86400000, networkIdHex: toHex(NETWORK_ID_REGTEST), anchorCensus: async () => ({ ok: false, why: 'not in this test' }) } });
  const pKey = toHex(P.round.pubkey);
  const census = new Set([pKey]);
  // V: the honest subject (victim), keyed probe door
  const port = 20000 + Math.floor(Math.random() * 10000);
  const V = await serve(openStore(), { plugins: [reg], port, chain: 'bitcoin-regtest', publicEndpoint: `http://127.0.0.1:${port}`,
    hosting: { holder: holderOf(), dayMs: 86400000, networkIdHex: toHex(NETWORK_ID_REGTEST), isCensusKey: (k) => census.has(k), anchorCensus: async () => ({ ok: false, why: 'no anchor' }) } });
  const vKey = toHex(V.round.pubkey);
  try {
    // the game id the victim hosts (public: its advert names it)
    const gid = toHex(reg.gameId);
    // kanban #4866: P tests a node only at the address that node announced - V announces its address at P, as every node does
    const ann = signAddressAnnouncement({ node: vKey, endpoint: `http://127.0.0.1:${port}`, atMs: Date.now() }, (d) => schnorr.sign(d, V.round.identity.secret));
    const took = await fetch(`http://127.0.0.1:${P.port}/address-announcement`, { method: 'POST', body: JSON.stringify(ann) });
    assert.ok(took.status === 200 || took.status === 409, `the announcement: ${took.status} ${await took.text()}`);
    // THE STRANGER: two GET /hosting/test at P naming the victim (no key, no bond - just public ids)
    for (let i = 0; i < 2; i++) {
      const r = await (await fetch(`http://127.0.0.1:${P.port}/hosting/test?node=${vKey}&address=${encodeURIComponent(`http://127.0.0.1:${port}`)}&games=${gid}`)).json();
      console.log(`stranger's test #${i + 1} at P: passed=${r.passed} step=${r.step} ${r.why || ''}`);
      assert.equal(r.passed, true, JSON.stringify(r));
    }
    // P'S OWN DAILY TEST IN ITS SLOT (hosting-prober.js runs exactly this with P's key)
    const daily = await runHostingTest({ base: `http://127.0.0.1:${port}`, subject: vKey, prober: pKey, sign: (d) => schnorr.sign(d, P.round.identity.secret), verify,
      game: { id: gid, clients: [reg.clientHash] }, allowHttp: true });
    console.log(`P's drawn daily test of the victim: ${JSON.stringify({ passed: daily.passed, busy: daily.busy, step: daily.step, why: daily.why })}`);
    const q = signHostingProbeAsk({ subject: vKey, seed: new Uint8Array(32).fill(7), n: 1024, prober: pKey, atMs: Date.now() }, (d) => schnorr.sign(d, P.round.identity.secret));
    const door = await fetch(`http://127.0.0.1:${port}/hosting/probe?seed=${q.seed}&n=${q.n}&prober=${q.prober}&at=${q.at}&sig=${q.sig}`);
    console.log(`the victim's probe door to P now: ${door.status} ${door.status === 200 ? `(${(await door.arrayBuffer()).byteLength} probe bytes)` : await door.text()}`);
    assert.equal(daily.busy, undefined, `the drawn prober's daily test is refused as busy: ${daily.why}`);
    assert.equal(daily.passed, true);
  } finally { await V.close(); await P.close(); }
});

test('kanban #4640: a "Test now" ask is signed as such - stripping or adding the mark breaks the signature', () => {
  const sk = new Uint8Array(32).fill(3), pk = toHex(schnorr.getPublicKey(sk)), subject = 'ab'.repeat(32), atMs = Date.now();
  const sign = (d) => schnorr.sign(d, sk);
  const now = signHostingProbeAsk({ subject, seed: new Uint8Array(32).fill(1), n: 1024, prober: pk, atMs, kind: 'now' }, sign);
  const daily = signHostingProbeAsk({ subject, seed: new Uint8Array(32).fill(1), n: 1024, prober: pk, atMs }, sign);
  assert.equal(now.kind, 'now'); assert.equal(daily.kind, undefined);
  assert.equal(checkHostingProbeAsk(now, { subject, verify, nowMs: atMs }).ok, true);
  assert.equal(checkHostingProbeAsk(daily, { subject, verify, nowMs: atMs }).ok, true);
  assert.equal(checkHostingProbeAsk({ ...now, kind: undefined }, { subject, verify, nowMs: atMs }).ok, false);
  assert.equal(checkHostingProbeAsk({ ...daily, kind: 'now' }, { subject, verify, nowMs: atMs }).ok, false);
  assert.equal(checkHostingProbeAsk({ ...now, kind: 'daily' }, { subject, verify, nowMs: atMs }).ok, false);
});
