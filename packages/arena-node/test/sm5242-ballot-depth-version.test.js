// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #5152, SPEC RULING #5242 Q1 (#1202, 2026-12-17): on the 2.0 line the #1196 ballot depth rule (decided 3 deep at least, a repeal's
// cooldown 2) comes with a VERSION, not a height (§27A.10 point 4): a proposal published where protocol 42 is in force is under it; one
// published where 41 is keeps the old rule (depth 1, cooldown 0). Testnet4's BALLOT_DEPTH_HEIGHT stays Infinity (1.9 history). The version
// is the one in force at the proposal's publication height; while it cannot be read, the door answers 503 and the tally does not decide.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { createBallotTally } from '../src/ballot-tally.js';
import { createProposals } from '../src/proposals.js';
import { encodeConfigProposalBody, proposalBodyId, proposalId, encodeVote, voteMessage, CLASS, CHOICE, SCHEDULES, REPEAL_SCHEDULES, configHashOf, BALLOT_DEPTH_HEIGHT, BALLOT_DEPTH_VERSION,
  underDepthRule, proposalStands } from '../../arena-protocol/src/ballot.js';
import { BALLOT_GENESIS, depositOutputsExpected } from '../../arena-protocol/src/ballot-chain.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const H = (b) => new Uint8Array(32).fill(b);
const key = (b) => { const secret = new Uint8Array(32).fill(b); return { secret, pubkey: schnorr.getPublicKey(secret) }; };
const A = key(0x31), B = key(0x32);
const CENSUS = [{ pubkey: A.pubkey, outpoint: 'aa:0', bondSats: 60000000n }, { pubkey: B.pubkey, outpoint: 'bb:0', bondSats: 40000000n }];
const NET = toHex(H(0x4e));
const vote = (who, idBytes, choice, height, txid) => ({ payload: encodeVote({ proposalId: idBytes, choice, signature: schnorr.sign(voteMessage(idBytes, choice), who.secret) }), height, txid });

/** A kept record: published at 100, voting from 100 + review for `voting` blocks, activation `cooldown` after. */
function kept({ publishedAt = 100, review = 0, voting = 7, cooldown = 0 } = {}) {
  const activationHeight = publishedAt + review + voting + cooldown;
  const p = { networkId: H(0x4e), parent: BALLOT_GENESIS.configHash, configHash: H(0x22), config: Uint8Array.of(2), class: CLASS.DESIGN, activationHeight, proposer: A.pubkey, depositTxid: H(0x77) };
  const signature = schnorr.sign(proposalBodyId(p), A.secret);
  const idBytes = proposalId({ ...p, signature });
  return { idBytes, record: { id: toHex(idBytes), proposal: toHex(Uint8Array.from([...encodeConfigProposalBody(p), ...signature])), networkId: NET, parent: toHex(p.parent),
    configHash: toHex(p.configHash), class: 'DESIGN', proposer: toHex(A.pubkey), publishedAt, depositSats: '1000', votingFrom: publishedAt + review,
    votingUntil: publishedAt + review + voting, activationHeight, repeal: false } };
}
const memStore = (records) => { const rows = new Map(records.map((r) => [r.id, r])); return { read: () => [...rows.values()], write: (l) => { for (const x of l) rows.set(x.id, x); } }; };
const seat = (records) => createProposals({ confirmedTx: async () => null, recipientsFor: () => null, lowestBondMinSatsFor: () => 100000n, verify, store: memStore(records) });


const T4 = BALLOT_DEPTH_HEIGHT.testnet4;                         // Infinity: no height switches it on testnet4
/** `inForce` (height -> version | null | undefined) as the seat's census read answers it; the sync side holds what was read. */
const versionReader = (inForce) => {
  const held = new Map();
  return { asked: [], at: async function (net, h) { this.asked.push(h); const v = inForce(h); if (v !== undefined) held.set(h, v); return v; },
    held: (net, h) => held.get(h) };
};

/** Run the tally tip by tip from 100 to 115 on testnet4's gate; answers the height it decided at (or null) and the phase it shows. */
async function decideAt({ cooldown, inForce }) {
  const k = kept({ cooldown });
  const votes = new Map([[101, [vote(A, k.idBytes, CHOICE.YES, 101, 'a1')]], [102, [vote(B, k.idBytes, CHOICE.YES, 102, 'b1')]]]);
  const proposals = seat([k.record]);
  const r = versionReader(inForce);
  let tip = 0;
  const t = createBallotTally({ proposals, tipHeight: async () => tip, votesAt: async (h) => votes.get(h) || [], censusAt: async () => CENSUS, verify,
    decideDepthFor: () => 6, minDecideDepthFor: () => 3, depthHeightFor: () => T4, depthVersionAt: (n, h) => r.at(n, h), depthVersionHeld: r.held, log: () => {} });
  for (tip = 100; tip <= 115; tip++) await t.pass();
  const p = proposals.list()[0];
  return { decidedAt: p.decided ? p.decided.decidedAt : null, state: p.state, phase: t.list()[0].phase, activation: k.record.activationHeight, asked: r.asked };
}

test('#5242 the rule by version: 42 in force at publication puts a proposal under it, 41 does not, and no height switches it', () => {
  assert.equal(BALLOT_DEPTH_VERSION, 42);
  assert.equal(T4, Number.POSITIVE_INFINITY, 'testnet4 keeps no compiled height (1.9 history)');
  assert.equal(underDepthRule(500, T4, 41), false);
  assert.equal(underDepthRule(500, T4, 42), true);
  assert.equal(underDepthRule(500, T4, null), false, 'no version in force: the old rule');
  assert.equal(underDepthRule(500, 0, 41), true, 'mainnet and regtest from their first block, as before');
  // proposalStands: a repeal published under 41 takes cooldown 0, under 42 cooldown 2
  const history = [{ config: Uint8Array.of(1) }, { config: Uint8Array.of(2) }];
  const p = { networkId: H(0x4e), parent: H(0x10), configHash: configHashOf(Uint8Array.of(1)), config: Uint8Array.of(1), class: CLASS.DESIGN, activationHeight: 920,
    proposer: A.pubkey, depositTxid: H(0x77) };
  const signed = { ...p, signature: schnorr.sign(proposalBodyId(p), A.secret) };
  const opts = { publishedAt: 200, depositSats: 1000, lowestBondMinSats: 100000n, verify, history, repealSchedule: REPEAL_SCHEDULES.mainnet, depthHeight: T4, minDecideDepth: 3 };
  assert.equal(proposalStands(signed, { ...opts, versionAtPublication: 41 }).ok, true, 'under 41: cooldown 0, activation right after its voting');
  const r42 = proposalStands(signed, { ...opts, versionAtPublication: 42 });
  console.log('  #5242 STANDS UNDER 42:', JSON.stringify(r42));
  assert.equal(r42.ok, false); assert.match(r42.why, /before the end of cooldown \(922\)/);
  assert.equal(proposalStands({ ...signed }, { ...opts, versionAtPublication: 42 }).ok, false);
});

test('#5242 the tally on testnet4: published under 41, decided at depth 1; under 42, 3 deep at least and a too-short activation never counted', async () => {
  const old = await decideAt({ cooldown: 0, inForce: () => 41 });
  console.log('  #5242 TALLY UNDER 41:', JSON.stringify({ decidedAt: old.decidedAt, state: old.state, activation: old.activation }));
  assert.deepEqual([old.decidedAt, old.state], [106, 'PASSED'], 'the last voting block 1 deep, the block before its activation');
  assert.ok(old.asked.length >= 1 && old.asked.every((h) => h === 100), 'the version read at its publication height');
  const two = await decideAt({ cooldown: 2, inForce: () => 42 });
  console.log('  #5242 TALLY UNDER 42:', JSON.stringify({ decidedAt: two.decidedAt, state: two.state, activation: two.activation }));
  assert.deepEqual([two.decidedAt, two.activation, two.state], [108, 109, 'PASSED'], '3 deep, the block before its activation');
  for (const cooldown of [0, 1]) {
    const r = await decideAt({ cooldown, inForce: () => 42 });
    assert.deepEqual([r.decidedAt, r.state, r.phase], [null, 'COUNTING', 'invalid'], `cooldown ${cooldown} under 42`);
  }
  // no version in force there: the old rule; a census not readable: never decided while it is not
  assert.equal((await decideAt({ cooldown: 0, inForce: () => null })).decidedAt, 106);
  const blind = await decideAt({ cooldown: 0, inForce: () => undefined });
  assert.deepEqual([blind.decidedAt, blind.state], [null, 'COUNTING'], 'not decided on a guess');
});
// INTAKE: proposals.add with a deposit on this seat's chain
const le = (n, bytes) => Uint8Array.from({ length: bytes }, (_, i) => Number((BigInt(n) >> BigInt(8 * i)) & 0xffn));
const tx = (outs) => Uint8Array.from([...le(2, 4), 1, ...new Uint8Array(32).fill(7), ...le(0, 4), 0, ...le(0xffffffff, 4),
  outs.length, ...outs.flatMap((o) => [...le(o.sats, 8), o.script.length, ...o.script]), ...le(0, 4)]);
const pk = (i) => Uint8Array.from([0x02, ...schnorr.getPublicKey(new Uint8Array(32).fill(i))]);
const SET = [{ recipientPk: pk(2), shareBps: 6000, label: 'a' }, { recipientPk: pk(3), shareBps: 4000, label: 'b' }];
function posted(config, activationHeight) {
  const want = depositOutputsExpected(1000, SET);
  const raw = tx(want.outputs.map((o) => ({ sats: o.sats, script: o.script })));
  const p = { networkId: H(0x4e), parent: H(0x10), configHash: configHashOf(config), config, class: CLASS.DESIGN, activationHeight, proposer: A.pubkey, depositTxid: Uint8Array.from(parseTransaction(raw).txid) };
  return { raw, hex: toHex(Uint8Array.from([...encodeConfigProposalBody(p), ...schnorr.sign(proposalBodyId(p), A.secret)])) };
}
const intake = (extra) => {
  const chain = new Map();
  const book = createProposals({ confirmedTx: async (txid) => chain.get(txid) || null, recipientsFor: () => SET, lowestBondMinSatsFor: () => 100000n, verify, store: memStore([]), ...extra });
  return async (config, activation) => {
    const x = posted(config, activation);
    chain.set(toHex(Uint8Array.from(parseTransaction(x.raw).txid).reverse()), { raw: x.raw, height: 200 });
    return book.add({ proposal: x.hex, blockHash: 'bb'.repeat(32) });
  };
};


test('#5242 intake on testnet4: a repeal published under 42 needs its 2-block cooldown, under 41 the old 0; a census not read is a 503', async () => {
  // a repeal of config 1 (live before 2): published 200, voting 200-919, mainnet's 0 / 720 / 2 repeal schedule (testnet4's cooldown is 2 too)
  const history = () => [{ config: Uint8Array.of(1) }, { config: Uint8Array.of(2) }];
  const under = (inForce) => { const r = versionReader(inForce); return intake({ historyFor: history, repealSchedule: REPEAL_SCHEDULES.mainnet, depthHeightFor: () => T4,
    minDecideDepthFor: () => 3, depthVersionAt: (n, h) => r.at(n, h), depthVersionHeld: r.held }); };
  const at42 = under(() => 42);
  const r = await at42(Uint8Array.of(1), 920);
  console.log('  #5242 INTAKE UNDER 42:', JSON.stringify({ status: r.status, why: r.why }));
  assert.equal(r.status, 422); assert.match(r.why, /before the end of cooldown \(922\)/);
  assert.equal((await at42(Uint8Array.of(1), 922)).status, 201);
  const old = await under(() => 41)(Uint8Array.of(1), 920);
  assert.deepEqual([old.status, old.repeal, old.votingUntil], [201, true, 920], old.why);
  const blind = await under(() => undefined)(Uint8Array.of(1), 922);
  assert.equal(blind.status, 503); assert.match(blind.why, /cannot yet read the census at height 200/);
});

test('#5242 intake: an activation fewer than 3 blocks after the last voting block is refused under 42, taken under 41', async () => {
  const short = { ...SCHEDULES.mainnet, [CLASS.DESIGN]: { review: 1, voting: 6, cooldown: 0 } };   // voting 201-206: activation 207 is 1 block after
  const under = (v) => intake({ schedule: short, depthHeightFor: () => T4, minDecideDepthFor: () => 3, depthVersionAt: async () => v, depthVersionHeld: () => v });
  const r = await under(42)(Uint8Array.of(7), 207);
  assert.equal(r.status, 422); assert.match(r.why, /invalid on its face/);
  assert.equal((await under(42)(Uint8Array.of(7), 209)).status, 201, '3 blocks after: taken');
  assert.equal((await under(41)(Uint8Array.of(7), 207)).status, 201);
});
