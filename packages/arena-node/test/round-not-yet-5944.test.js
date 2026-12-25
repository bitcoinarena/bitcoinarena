// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A ROUND REFUSED FOR A REASON THAT PASSES LATER IS KEPT, NOT LEFT AT 409 UNTIL A RESTART (kanban #5944). A round of 41 posted while
// the hosting root that governs its census is not judged here yet: 202, and its signer nodes are assigned once the root is judged, by the
// same process. A wrong census root is not such a reason: with no absent claim held for it (22 and up) or with none possible (below 22)
// the answer stays 409.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { lockPort, bondedChainSlot, bondedChainFor } from './lock-fixture.js';
import { b32, contractFor, wait } from './window-fixture.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { dutyMarkerOutput } from '../../arena-protocol/src/duty.js';
import { hostingMarkerOutput, hostingRoot, hostingDayOf } from '../../arena-protocol/src/hosting-standing.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { HOSTED } from './plugins/hosted.js';

const DAY_MS = 86400000;

/** A version-2 transaction with one input and these outputs (no witness). */
function rawTx(outs) {
  const raw = []; const u32 = (n) => raw.push(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255);
  u32(2); raw.push(1, ...new Array(32).fill(0x3a)); u32(0); raw.push(0); u32(0xffffffff);
  raw.push(outs.length);
  for (const o of outs) raw.push(...new Array(8).fill(0), o.script.length, ...o.script);
  u32(0);
  return Uint8Array.from(raw);
}

test('#5944 a round posted before its hosting root is judged is 202 and assigned once it is judged; a wrong census root stays 409', async () => {
  const port = lockPort(); port.moduleVersion = async () => ({ major: 1, minor: 100 });
  const slot = bondedChainSlot(port);
  const holder = { dayMs: DAY_MS, answer: null, verdict(root) { return this.answer ? this.answer(root) : { ok: false, notYet: true, why: 'not judged' }; } };
  const d = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, stakeLocks: slot.port, funded: () => true, chainFor: slot.chainFor,
    randomnessFor: slot.randomnessFor, claimKeyFor: () => new Uint8Array(33).fill(2), hosting: { holder } });
  try {
    const base = `http://localhost:${d.port}`;
    const sec = [d.round.identity.secret, new Uint8Array(32).fill(0x52), new Uint8Array(32).fill(0x53)];
    const nodes = [d.round.pubkey, schnorr.getPublicKey(sec[1]), schnorr.getPublicKey(sec[2])];
    const now = BigInt(Date.now());
    const day = hostingDayOf(Number(now), DAY_MS) - 1;
    const root = toHex(hostingRoot({ day, anchor: 899000, noStanding: [] }));
    slot.extra = { 899990: [rawTx([hostingMarkerOutput(day, root), dutyMarkerOutput(day, 'rps-day')])] };
    const drafted = { ...contractFor(nodes, 0n, [base]), committeeTimeMs: now - 1000n, startTimeMs: now + 59000n, entryCloseMs: now + 179000n, stakeMsat: 0n };
    const chainRoot = bondedChainFor(nodes, drafted, slot, { protocolVersions: Array.from({ length: 41 }, (_, i) => i + 1), signers: sec,
      endpoints: [`ws://localhost:${d.port}`, `ws://localhost:${d.port}/two`, `ws://localhost:${d.port}/three`] }).censusRoot;
    const post = async (c) => { const r = await fetch(`${base}/round`, { method: 'POST', body: encodeRoundContract(c) }); return { status: r.status, why: r.status === 409 ? await r.text() : '' }; };
    const assignedHere = async (c) => ((await (await fetch(`${base}/rounds`)).json()).rounds.find((x) => x.id === toHex(roundId(c))) || {}).assignedHere === true;

    const ahead = { ...drafted, protocolVersion: 41, censusRoot: chainRoot };
    // the federation's module version is asked in the background by the first post (named-claim-gate.js), which stores nothing
    let posted = await post(ahead);
    for (const stop = Date.now() + 5000; Date.now() < stop && /its federation does not run it/.test(posted.why); await wait(50)) posted = await post(ahead);
    assert.equal(posted.status, 202, `posted before its hosting root is judged: ${posted.why}`);
    assert.equal(await assignedHere(ahead), false, 'signer nodes were assigned before the hosting root was judged');

    holder.answer = (r) => (r === root ? { ok: true, day, standing: new Set(nodes.map(toHex)) } : { ok: false, refused: true });
    let assigned = false;
    for (const stop = Date.now() + 20000; Date.now() < stop && !assigned; await wait(250)) assigned = await assignedHere(ahead);
    assert.equal(assigned, true, 'the round was never assigned after its hosting root was judged');

    const wrong = await post({ ...ahead, startTimeMs: now + 60000n, censusRoot: b32(7) });
    assert.equal(wrong.status, 409, 'a round of 41 naming another census root, no absent claim held');
    assert.match(wrong.why, /names census root .* and the chain gives .*no absent claim is held here for that root/);

  } finally { await d.close(); }
});

test('#5944 a wrong census root before absent claims stays 409', async () => {
  const slot = bondedChainSlot();
  const d = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, stakeLocks: slot.port, funded: () => true,
    chainFor: slot.chainFor, randomnessFor: slot.randomnessFor });
  try {
    const base = `http://localhost:${d.port}`;
    const nodes = [d.round.pubkey, schnorr.getPublicKey(b32(2)), schnorr.getPublicKey(b32(3))];
    const now = BigInt(Date.now());
    const drafted = { ...contractFor(nodes, 0n, [base]), committeeTimeMs: now - 1000n, startTimeMs: now + 59000n, entryCloseMs: now + 179000n, stakeMsat: 0n };
    bondedChainFor(nodes, drafted, slot);
    const response = await fetch(`${base}/round`, { method: 'POST', body: encodeRoundContract({ ...drafted, censusRoot: b32(7) }) });
    const below = { status: response.status, why: await response.text() };
    assert.equal(below.status, 409, 'a round below 22 naming another census root');
    assert.match(below.why, /names census root .* and the chain gives/);
    assert.doesNotMatch(below.why, /absent claim/);
  } finally { await d.close(); }
});
