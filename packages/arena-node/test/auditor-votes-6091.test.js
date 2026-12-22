// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE VOTE A SEAT KEY OF THE ROUND, THROUGH THE SERVER'S OWN SEAT ADDRESSES (kanban #6091): the auditor asks the operator's list or the
// committee's addresses (auditSeats), and more than half of the round's seven signer nodes - not of the addresses - say what a round holds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { sevenSignerNodes, opts, WINDOW_MS } from './window-fixture.js';
import { testNow, skipTo } from './test-clock.js';
import { CLOCK } from './block-clock.js';
import { assumeAssigned } from './assignment.js';
import { seatBox } from './seat-box.js';
import { HOSTED } from './plugins/hosted.js';
import { AUDITOR_VERSION } from '../../arena-protocol/src/constants.js';
import { decodeEntryContract, encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';

/** A round on one seat daemon whose two runs five of seven signed, the daemon that audits it, and boxes in front of the seat. */
async function world({ census = true } = {}) {
  const box = { key: null }, lines = [], boxes = [];
  const audit = { everyMs: 0, setFor: () => (box.key ? { eligible: new Map([[box.key, 1n]]), total: 1n } : null) };
  const w = await sevenSignerNodes(WINDOW_MS, undefined, { endMs: testNow() + 4000, storedBeforeTheRule: true, round: { protocolVersion: AUDITOR_VERSION },
    serveOpts: { audit } });
  const auditor = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, ...opts, stakeLocks: w.slot.port,
    ...(census ? { chainFor: w.slot.chainFor } : {}), randomnessFor: w.slot.randomnessFor, claimKeyFor: () => new Uint8Array(33).fill(2), audit });
  auditor.round.chainView = CLOCK.chainView();
  box.key = toHex(auditor.round.pubkey);
  auditor.round.open(w.contract);
  assumeAssigned(auditor.round, w.rid, w.contract.nodes);
  w.sign('agrees', () => ({}));
  w.sign('dissents', () => ({}));
  skipTo(Number(windowsOf(w.contract).openMs) + 1000);
  const said = console.log;
  console.log = (...a) => { lines.push(a.join(' ')); };
  return { w, auditor, lines, holder: `http://127.0.0.1:${w.holder.port}`,
    boxed: async (o) => { const b = await seatBox(w.holder.port, o); boxes.push(b); return b.at; },
    held: () => w.holder.round.db.prepare('SELECT COUNT(*) AS n FROM audits').get().n,
    objected: () => Object.values(w.runs).filter((r) => w.holder.round.objected(w.rid, r.eid)).length,
    close: async () => { console.log = said; await auditor.close(); await Promise.all(boxes.map((b) => b.close())); await w.close(); } };
}

const stranger = () => randomBytes(32);
const noVote = (lines) => lines.flatMap((l) => l.match(/(http\S+) answers and adds no vote/)?.[1] ?? []);
// a second entry of the same player beside the first one, with that one's genuine signed results
const madeUp = (entries) => {
  const e = decodeEntryContract(fromHex(entries[0].entry));
  const made = { ...e, sessionPubkey: new Uint8Array(32).fill(5) };
  return [...entries, { ...entries[0], id: toHex(entryId(made)), entry: toHex(encodeEntryContract(made)) }];
};
const WAITS = /not decided: entry [0-9a-f]{16} has no run that 4 of the round's seats name/;

test('two addresses of a seat are one vote, and a box of no seat on the operator\'s list has none', { timeout: 170000 }, async () => {
  const t = await world();
  try {
    const [a, b, c] = t.w.others;
    const first = await t.boxed({ secret: a });
    t.auditor.verifier.peers = [t.holder, `${t.holder}/.`, first, `${first}/.`, await t.boxed({ secret: b })];
    assert.deepEqual(await t.auditor.auditor.pass(), [], 'three seats at five addresses');
    assert.ok(t.lines.some((l) => WAITS.test(l)), t.lines.join('\n'));
    assert.deepEqual(noVote(t.lines), [`${t.holder}/.`], 'the holder has voted from its own address');

    const strangers = [await t.boxed({ secret: stranger() }), await t.boxed({ secret: stranger() }), await t.boxed()];
    t.auditor.verifier.peers = [...t.auditor.verifier.peers, ...strangers];
    assert.deepEqual(await t.auditor.auditor.pass(), [], 'three boxes of no seat add nothing');
    assert.deepEqual(noVote(t.lines).slice(1), strangers, 'each asked, and named once');
    assert.deepEqual([t.held(), t.objected()], [0, 0]);

    t.auditor.verifier.peers = [...t.auditor.verifier.peers, await t.boxed({ secret: c })];
    assert.equal((await t.auditor.auditor.pass())[0]?.audited, 2, 'the fourth seat');
    assert.equal(t.held(), 1);
  } finally { await t.close(); }
});

test('a made-up entry that two dishonest seats, a relaying box and three boxes of no seat list is left out', { timeout: 170000 }, async () => {
  const t = await world();
  try {
    const honest = await Promise.all(t.w.others.slice(0, 3).map((secret) => t.boxed({ secret })));
    const dishonest = [await t.boxed({ secret: t.w.others[3], rows: madeUp }), await t.boxed({ secret: t.w.others[4], rows: madeUp })];
    const relay = await t.boxed({ relay: true, rows: madeUp });
    const strangers = [];
    for (let i = 0; i < 3; i++) strangers.push(await t.boxed({ secret: stranger(), rows: madeUp }));
    t.auditor.verifier.peers = [...dishonest, relay, ...strangers, t.holder, ...honest];
    const [did] = await t.auditor.auditor.pass();
    assert.equal(did?.audited, 2, JSON.stringify(did) + t.lines.join('\n'));
    assert.ok(t.lines.some((l) => /: 1 entries left out/.test(l)), t.lines.join('\n'));
    assert.deepEqual(noVote(t.lines), [relay, ...strangers], 'the holder answered at its own address, so no box passes for it');
    assert.deepEqual([t.held(), t.objected()], [1, 0]);
  } finally { await t.close(); }
});

test('a round that waits to the end of its window ends as without an auditor', { timeout: 170000 }, async () => {
  const t = await world();
  try {
    t.auditor.verifier.peers = [t.holder, await t.boxed({ secret: t.w.others[0] })];
    assert.deepEqual(await t.auditor.auditor.pass(), [], 'two seats');
    assert.ok(t.lines.some((l) => WAITS.test(l)), t.lines.join('\n'));
    skipTo(Number(windowsOf(t.w.contract).closeMs) + 10);
    assert.deepEqual(await t.auditor.auditor.pass(), []);
    assert.deepEqual([t.held(), t.objected()], [0, 0]);
    const f = await t.w.finalNow('agrees');
    assert.equal(f.state, 'FINAL', f.why);
  } finally { await t.close(); }
});

test('a settlement seat that is no game seat votes', { timeout: 170000 }, async () => {
  // no census on the auditor: auditSeats gives the addresses kept at seating, for both roles
  const t = await world({ census: false });
  try {
    const node = (secret) => toHex(schnorr.getPublicKey(secret));
    const [a, b, c] = t.w.others;
    const kept = (role, pairs) => t.auditor.round.keepRoundPeers(t.w.rid, role, pairs);
    const at = async (secret) => ({ node: node(secret), endpoint: await t.boxed() });
    const [A, B, C] = [await at(a), await at(b), await at(c)];
    kept('game', [{ node: toHex(t.w.holder.round.pubkey), endpoint: t.holder }, A, B]);
    kept('settlement', [B]);
    assert.deepEqual(await t.auditor.auditor.pass(), [], 'three seats');
    assert.ok(t.lines.some((l) => WAITS.test(l)), t.lines.join('\n'));
    kept('settlement', [C]);
    assert.equal((await t.auditor.auditor.pass())[0]?.audited, 2, `with the settlement seat: ${t.lines.join('\n')}`);
  } finally { await t.close(); }
});
