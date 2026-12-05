// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// #1489 q92-seat-gossip-2: ONE SEATED MEMBER'S PUSH (POST /dkg-attempts) OF ITS OWN SIGNED PROPOSAL PADDED WITH JUNK ABANDONs makes an
// honest member run one BIP-340 check per ABANDON before anything refuses the proposal.
//
// proposalValid refuses a proposal of attempt k carrying more than (|S| - t + 1) * k ABANDONs ("a proposal padded with ABANDONs would only
// cost every seat a signature check each"), but finishAttempts' takeEach calls warmProof FIRST (kanban #4067), and warmProof checks every
// ABANDON whose k is below the proposal's and whose signer is a member - with no such bound. The member only has to be the proposer of
// attempt k (k = its rank + 7, say) and sign its proposal; the ABANDONs need not verify. A failed proposal is not kept in the pool, so a
// second proposal of the same k in the same push is warmed again; and fresh junk each push is never a cache hit. One 1 MB push = ~4,000
// checks; GET /dkg-attempts answers (1 MB per peer per run) are read the same way.
// Safe behaviour: a proposal of attempt k costs at most (|S| - t + 1) * k ABANDON checks (here at most 3 * k), whatever it carries.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { Dkg } from '../src/dkg.js';
import { makeProposal, encodeBundle } from '../src/dkg-attempts.js';
import { feldmanGroup, tweakPoint } from '../src/curve.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { schnorr } from '@noble/curves/secp256k1.js';

const curve = { ...feldmanGroup, tweakPoint };
const rand = (n) => new Uint8Array(randomBytes(n));
const DEADLINE = 30000, WINDOW = 20000, LATE = 10000;

test('a member\'s pushed proposal padded with junk ABANDONs costs at most (|S| - t + 1) * k signature checks', async () => {
  const clock = { now: 1_000_000 };
  const dkgs = [];
  const fetcherOf = () => async (url, o = {}) => {
    const u = new URL(url); const i = Number(u.hostname.slice(1)); const method = o.method || 'GET';
    const d = dkgs[i]; const epoch = fromHex(u.searchParams.get('epoch'));
    if (u.pathname === '/dkg' && method === 'POST') { const r = await d.accept(new Uint8Array(o.body)); return r.ok ? new Response('ok') : new Response(r.why, { status: r.asksDealer ? 202 : 409 }); }
    if (u.pathname === '/dkg') { const held = d.round.epoch(epoch); return held && held.mine ? new Response(held.mine) : new Response('none', { status: 404 }); }
    if (u.pathname === '/dkg-attempts' && method === 'POST') { const a = await d.answerProposal(epoch, String(o.body)); return a.ok ? new Response(a.text) : new Response(a.why, { status: 409 }); }
    if (u.pathname === '/dkg-attempts') { const a = d.attemptsBytes(epoch); return a.ok ? new Response(a.text) : new Response(a.why, { status: 409 }); }
    return new Response('no such door', { status: 404 });
  };
  for (let i = 0; i < 7; i++)
    dkgs.push(new Dkg(new Round(openStore(':memory:')), { curve, random: rand, fetcher: fetcherOf(i), qualified: true,
      deadlineMs: DEADLINE, windowMs: WINDOW, lateMs: LATE, now: () => clock.now }));
  const nodes = dkgs.map((d) => d.round.pubkey);
  const peersOf = (i) => dkgs.map((_, j) => `http://n${j}`).filter((_, j) => j !== i);
  // every member deals and holds every dealing - before the DKG deadline, so nothing is signed and no key forms
  for (let pass = 0; pass < 2; pass++) for (let i = 0; i < 7; i++) await dkgs[i].run(nodes, peersOf(i), { needed: 5 });
  const epochId = dkgs[0].epochFor(nodes).epochId;
  clock.now += DEADLINE + 1000;          // past D; the honest target has not run since, so its key has not formed

  const S = [...nodes].sort((a, b) => (toHex(a) < toHex(b) ? -1 : 1));
  const attacker = 0, target = 1;
  const rank = S.findIndex((k) => toHex(k) === toHex(nodes[attacker]));
  const k = rank + 7;                    // an attempt this member proposes (rank k mod 7); its proof may carry at most 3 * k ABANDONs
  const junk = Array.from({ length: 4000 }, (_, j) => ({ k: j % k, signer: S[j % 7], sig: rand(64) }));
  const p = makeProposal({ epochId, k, proposer: nodes[attacker], q: [], claimPk: rand(33), abandons: junk },
    (digest) => schnorr.sign(digest, dkgs[attacker].round.identity.secret));
  const body = encodeBundle({ from: nodes[attacker], messages: [p] });
  assert.ok(body.length <= (1 << 20), `the push is ${body.length} bytes, within the 1 MB a push may be`);

  const id = toHex(epochId);
  const before = dkgs[target].attemptChecks.get(id)?.seen.size || 0;
  let calls = 0; const vk = dkgs[target].verifyKept.bind(dkgs[target]); dkgs[target].verifyKept = (...a) => { calls++; return vk(...a); };
  const fa = dkgs[target].finishAttempts.bind(dkgs[target]); let fr = null; dkgs[target].finishAttempts = async (...a) => { fr = await fa(...a); return fr; };
  const t0 = performance.now();
  const said = await dkgs[target].answerProposal(epochId, body);
  console.log("  calls:", calls, "finish:", fr && String(fr.why).slice(0,200), "share:", !!dkgs[target].round.epoch(epochId).share);
  console.log("  answer:", said.ok, String(said.why || "").slice(0, 200), "S same order:", dkgs[target].round.epoch(epochId).signerNodes.map(toHex).join() === S.map(toHex).join());
  const ms = performance.now() - t0;
  const checks = (dkgs[target].attemptChecks.get(id)?.seen.size || 0) - before;
  console.log(`  FACTS: one ${body.length}-byte push of attempt ${k}'s proposal with ${junk.length} junk ABANDONs: ${checks} signature checks kept, ${ms.toFixed(0)} ms at the target`);
  assert.ok(checks <= 3 * k + 16, `one member's push made an honest member check ${checks} signatures (its proof may carry ${3 * k})`);
});
