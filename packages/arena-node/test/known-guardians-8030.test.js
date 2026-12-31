// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #8030: a paid round only in a federation whose guardians this node knows. The test federation has no guardian list, so a node
// that reads testnet4 refuses it: no new paid round or entry names it, a free one is untouched, and the lock of an entry held already is taken.
import { CLOCK } from './block-clock.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { unknownGuardiansRefusal } from '../src/known-guardians.js';
import { KNOWN_GOOD_FEDERATIONS } from '../../arena-protocol/src/known-federations.js';
import { assumeAssigned } from './assignment.js';
import { lockPort, bondedChainSlot, bondedChainFor } from './lock-fixture.js';
import { lockAndPlay, curve, lnurl, untilEverySeatHolds } from './lock-round-fixture.js';
import { presentDay, b32, STAKE, WINDOW_MS, contractFor, opts } from './window-fixture.js';
import { testNow, skipTo } from './test-clock.js';
import { encodeRoundContract, encodeEntryContract, entryId, roundId } from '../../arena-protocol/src/contracts.js';
import { lockFieldsToJson } from '../../arena-protocol/src/stake-lock.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { HOSTED } from './plugins/hosted.js';

const WORDS = /is not one whose guardians this node knows: no paid round or deposit names it/;

test('#8030 unknownGuardiansRefusal: a paid round of an unlisted federation outside regtest, and nothing else', () => {
  const unlisted = new Uint8Array(32).fill(0x17);
  const paid = (federationId, stakeMsat = 1000n) => ({ stakeMsat, federationId });
  for (const network of ['testnet4', 'bitcoin-testnet4', 'bitcoin-mainnet']) {
    assert.match(unknownGuardiansRefusal(paid(unlisted), { network }), /^federation 1717171717171717 is not one whose guardians this node knows: no paid round or deposit names it$/);
  }
  const listed = Object.keys(KNOWN_GOOD_FEDERATIONS).filter((f) => KNOWN_GOOD_FEDERATIONS[f].guardianNodes);
  assert.equal(listed.length, 3, 'the three listed federations');
  for (const f of listed) assert.equal(unknownGuardiansRefusal(paid(fromHex(f)), { network: 'bitcoin-testnet4' }), null, f.slice(0, 8));
  for (const network of ['regtest', 'bitcoin-regtest', null, undefined]) assert.equal(unknownGuardiansRefusal(paid(unlisted), { network }), null, String(network));
  assert.equal(unknownGuardiansRefusal(paid(unlisted, 0n), { network: 'testnet4' }), null, 'a free round');
  assert.equal(unknownGuardiansRefusal(null, { network: 'testnet4' }), null);
  assert.equal(unknownGuardiansRefusal(paid(unlisted), { network: 'testnet4', nodesOf: () => ['aa'] }), null, 'a list given');
});

const player = (name, n) => ({ name, key: b32(n), worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] });

// a socket the old daemon held may be handed out once more after the restart: asked again
async function ask(url, body) {
  for (let i = 0; ; i++) { try { return await fetch(url, body === undefined ? {} : { method: 'POST', body }); } catch (e) { if (i >= 3) throw e; await new Promise((r) => setTimeout(r, 200)); } }
}

async function seatsOnDisk() {
  const dir = mkdtempSync(join(tmpdir(), 'known-guardians-8030-'));
  const slot = bondedChainSlot(lockPort());
  const port = slot.port;
  const address = lnurl(port);
  const start = async (name, at = 0, more = {}) => {
    const d = await serve(openStore(join(dir, `${name}.sqlite`)),
      { plugins: HOSTED, port: at, ...opts, stakeLocks: port, poolCurve: curve, finality: { everyMs: 100 }, lnurlFetch: address.fetchLike,
        chainFor: slot.chainFor, randomnessFor: slot.randomnessFor, ...more });
    d.round.chainView = CLOCK.chainView();
    return d;
  };
  const w = { port, lnurl: address, a: null, b: null };
  w.close = async () => { let err; for (const d of [w.a, w.b]) if (d) try { await d.close(); } catch (e) { err ??= e; } if (err) throw err; };
  try {
    w.a = await start('a');
    w.b = await start('b');
    const wire = () => {
      w.nodes = [w.a, w.b];
      for (const [d, o] of [[w.a, w.b], [w.b, w.a]]) {
        const there = [`http://127.0.0.1:${o.port}`];
        d.verifier.peers = there; d.stakeSecrets.peers = there; d.dkg.peers = there;
      }
    };
    wire();
    w.c = presentDay({ ...contractFor([w.a.round.pubkey, w.b.round.pubkey], BigInt(WINDOW_MS), [w.a, w.b].map((d) => `http://127.0.0.1:${d.port}`)),
      custody: 'FEDERATION', federationId: TEST_FEDERATION_ID, minScore: 1, stakeMsat: STAKE }, testNow() + 3000);
    w.c = { ...w.c, censusRoot: bondedChainFor(w.c.nodes, w.c, slot, { endpoints: [w.a, w.b].map((d) => `ws://127.0.0.1:${d.port}`) }).censusRoot };
    w.rid = roundId(w.c);
    w.randomness = slot.randomnessFor({ contract: w.c }).hash;
    for (const d of [w.a, w.b]) {
      const r = await fetch(`http://127.0.0.1:${d.port}/round`, { method: 'POST', body: encodeRoundContract(w.c) });
      assert.equal(r.status, 201, await r.text());
      assumeAssigned(d.round, w.rid, w.c.nodes);
    }
    await untilEverySeatHolds([w.a, w.b], (d) => d.dkg.signerNodeFor(w.c.nodes), async () => { for (const d of [w.a, w.b]) await d.dkg.run(w.c.nodes); }, 'the round\'s claim key');
    const held = w.a.dkg.signerNodeFor(w.c.nodes);
    assert.equal(held.ok, true, held.why);
    w.claimPk = held.pool.groupPublicKey;
    w.needed = 2;
    // both seats started again on their files and ports, reading testnet4
    w.restartOnTestnet4 = async () => {
      const at = { a: w.a.port, b: w.b.port };
      await w.a.close(); await w.b.close();
      w.a = await start('a', at.a, { chain: 'bitcoin-testnet4' }); w.b = await start('b', at.b, { chain: 'bitcoin-testnet4' });
      wire();
    };
    return w;
  } catch (e) { try { await w.close(); } catch { /* the setup error is the one to report */ } throw e; }
}

test('#8030 a testnet4 node: no new paid round or entry in an unlisted federation, a free round is taken, a held entry\'s lock too', { timeout: 120000 }, async () => {
  const w = await seatsOnDisk();
  try {
    skipTo(Number(w.c.committeeTimeMs) + 20);
    const p = await lockAndPlay(w, player('p', 0x74), { only: [], noMarks: true });
    for (const d of w.nodes) assert.ok(d.round.entry(p.eid), 'the entry is held at every seat');
    await w.restartOnTestnet4();
    const base = `http://127.0.0.1:${w.a.port}`;
    const listed = async () => (await (await ask(`${base}/rounds`)).text());

    // the round that holds an entry goes on: its lock is taken
    const lock = await ask(`${base}/lock?entry=${toHex(p.eid)}`, JSON.stringify(lockFieldsToJson(p.fields)));
    const lockText = await lock.text();
    assert.equal(lock.status, 201, lockText);

    // a new entry is refused with the words
    const other = { ...p.entry, playerPubkey: b32(0x75), stakeLockOutpoint: { txid: b32(0x76), outIdx: 0n } };
    const join_ = await ask(`${base}/entry`, encodeEntryContract(other));
    const joinText = await join_.text();
    assert.equal(join_.status, 409, joinText);
    assert.match(joinText, WORDS);
    assert.ok(!w.a.round.entry(entryId(other)), 'not held');

    // a new paid round of that federation is not listed; a free one is
    const paid = { ...w.c, startTimeMs: w.c.startTimeMs + 1000n, entryCloseMs: w.c.entryCloseMs + 1000n, committeeTimeMs: w.c.committeeTimeMs + 1000n };
    const free = { ...paid, stakeMsat: 0n };
    const paidRes = await ask(`${base}/round`, encodeRoundContract(paid));
    const freeRes = await ask(`${base}/round`, encodeRoundContract(free));
    const freeText = await freeRes.text();
    assert.equal(freeRes.status, 201, freeText);
    const list = await listed();
    console.log('  FACTS:', JSON.stringify({ paid: paidRes.status, free: freeRes.status, list: list.slice(0, 200) }));
    assert.ok(list.includes(toHex(roundId(free))), 'the free round is listed');
    assert.ok(!list.includes(toHex(roundId(paid))), 'the paid round of an unlisted federation is listed');
    assert.ok(!list.includes(toHex(w.rid)), 'the round held from before takes no new entry, so it is listed no more');
  } finally { await w.close(); }
});
