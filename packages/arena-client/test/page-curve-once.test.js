// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PAGE WORKS OUT EACH PUBLIC SIGNATURE AND BOND ONCE (cards #5985, #5825), and so do an open lobby's repaints. Counted at
// the curve library the page's curve calls (its objects are frozen, so page-curve.js is handed a counting copy of them), not
// in milliseconds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { chainOf } from '../../arena-protocol/tools/chainview.js';
import { bondTransaction, advertUpdateTransaction } from '../../arena-protocol/tools/bond.js';
import { advertId } from '../../arena-protocol/src/advert.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { merkleBranchOf } from '../../arena-protocol/src/chain.js';
import { entryFromEvidence } from '../../arena-protocol/src/client-committee.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { encodeClaimKeyAttestation, claimKeyAttestationId } from '../../arena-protocol/src/claim-key.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { lobbyListingId } from '../../arena-protocol/src/lobby-listing.js';
import { encodeLobbyName, lobbyNameId } from '../../arena-protocol/src/lobby-name.js';
import { MIN_ENTRY_WINDOW_MS } from '../../arena-protocol/src/constants.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { bondFor, genesis } from '../../arena-node/test/curve.js';
import { schnorr } from '../../arena-node/src/schnorr.js';
import { attestedClaimKey } from '../src/join.js';

// what the page's curve asked of the library: signatures checked, points lifted for a bond's output key or aggregate.
// `say`: what the library answers to a check instead of its own answer
const ops = globalThis.pageCurveOps = { verify: 0, lift: 0, say: undefined };
registerHooks({
  resolve(specifier, context, next) {
    const found = next(specifier, context);
    if (specifier !== '@noble/curves/secp256k1.js' || !String(context.parentURL).endsWith('/src/page-curve.js')) return found;
    return { url: `counted-curve:${found.url}`, shortCircuit: true };
  },
  load(url, context, next) {
    if (!url.startsWith('counted-curve:')) return next(url, context);
    return { format: 'module', shortCircuit: true, source: `
      import * as real from ${JSON.stringify(url.slice('counted-curve:'.length))};
      const ops = globalThis.pageCurveOps;
      export const secp256k1 = real.secp256k1;
      export const schnorr = { ...real.schnorr,
        verify: (...a) => { ops.verify++; return ops.say ?? real.schnorr.verify(...a); },
        utils: { ...real.schnorr.utils, lift_x: (x) => { ops.lift++; return real.schnorr.utils.lift_x(x); } } };
    ` };
  },
});
const { pageCurve } = await import('../src/page-curve.js');
const { fetchLobby, LOBBY_REREAD_MS } = await import('../src/lobby.js');

const b32 = (n) => new Uint8Array(32).fill(n);
const delta = (from) => ({ verify: ops.verify - from.verify, lift: ops.lift - from.lift });

test('7 seats that hand 7 signatures of one claim key cost 7 checks, and reading it again costs none', async () => {
  const secrets = Array.from({ length: 7 }, (_, i) => b32(i + 1));
  const signerNodes = secrets.map((s) => schnorr.getPublicKey(s));
  const id = b32(9);
  const claimPk = pageCurve.pointFromScalar(12345n);
  const answers = signerNodes.map((signerNodePubkey, i) => {
    const a = { roundId: id, claimPk, signerNodePubkey };
    const body = encodeClaimKeyAttestation(a);
    const out = new Uint8Array(body.length + 64);
    out.set(body);
    out.set(schnorr.sign(claimKeyAttestationId(a), secrets[i]), body.length);
    return out;
  });
  const nodes = signerNodes.map((_, i) => `http://s${i}`);
  const fetcher = async (u) => new Response(answers[Number(/\/\/s(\d)/.exec(u)[1])], { status: 200 });
  let asked = 0;
  const curve = { ...pageCurve, verify: (...a) => { asked++; return pageCurve.verify(...a); } };
  const read = async () => {
    const from = asked;
    const got = await attestedClaimKey({ round: { id, settlementSlots: 7 }, nodes, signerNodes, curve, fetcher });
    assert.equal(got.ok, true, got.why);
    // the answers after the one that reached the threshold are still judged: wait for the last, with an end
    for (let i = 0; asked - from < 28 && i < 1000; i++) await new Promise(setImmediate);
    return toHex(got.claimPk);
  };

  let from = { ...ops };
  assert.equal(await read(), toHex(claimPk));
  assert.ok(asked > 7, `each answer is judged with every signature held: ${asked} asks`);
  assert.equal(delta(from).verify, 7);
  from = { ...ops };
  assert.equal(await read(), toHex(claimPk));
  assert.equal(delta(from).verify, 0);
});

test('a second census over the same bonds checks no signature and lifts no point', () => {
  const BONDS = 7, F = 900000;
  const bonds = [], updates = [];
  for (let i = 0; i < BONDS; i++) {
    const secret = b32(i + 21);
    const nodePubkey = schnorr.getPublicKey(secret);
    const advert = (timestamp) => ({ nodePubkey, operatorId: `op${i}`, protocolVersions: [42], roles: ['game', 'settlement'], hostedGames: [b32(1)],
      endpoint: `ws://node${i}`, region: 'eu', capacityClass: 1, softwareHash: b32(2), settlementCapabilities: 0, lightningCapabilities: 0,
      bondTxid: new Uint8Array(32), bondVout: 0, bondScriptTemplateVersion: 1, payoutPubkey: b32(3), guardianOf: [], timestamp });
    const first = advert(1788700000000n);
    const tx = bondTransaction(first, { previousTxid: b32(100 + i), outputKey: bondFor(nodePubkey), signature: schnorr.sign(advertId(first), secret) });
    bonds.push(tx);
    const newer = advert(1788700100000n);
    updates.push(advertUpdateTransaction(newer, { bondTxid: parseTransaction(tx).txid, signature: schnorr.sign(advertId(newer), secret), previousTxid: b32(100 + i) }));
  }
  const view = chainOf([{ transactions: bonds }, { transactions: updates }, ...Array.from({ length: 40 }, () => ({ transactions: [] }))], F);
  const headers = view.blocks.map((b) => b.header);
  const proof = (txs, i) => ({ transaction: toHex(txs[i]), position: i, branch: merkleBranchOf(txs.map((t) => parseTransaction(t).txid), i).map(toHex) });
  const evidence = bonds.map((_, i) => ({ ...proof(bonds, i), update: proof(updates, i) }));
  const census = (censusHeight) => {
    const from = { ...ops };
    for (const item of evidence) {
      const got = entryFromEvidence(item, {
        contract: { networkId: NETWORK_ID_REGTEST, protocolVersion: 42, censusHeight, censusConfirmations: 6, bondMinSats: 50000n },
        headers, firstHeight: F, verify: pageCurve.verify,
        bond: { arbitrationKeys: genesis.arbitrationKeys, arbitrationK: genesis.arbitrationK, bondMaturity: genesis.bondMaturity,
          tweakPoint: pageCurve.bondTweakPoint, combine: pageCurve.bondCombine },
      });
      assert.equal(got.ok, true, got.why);
    }
    return delta(from);
  };

  const first = census(F + 20);
  assert.equal(first.verify, 2 * BONDS, 'each bond\'s own signature and its update\'s');
  assert.ok(first.lift >= BONDS, `each bond's output key is rebuilt: ${first.lift} points lifted`);
  assert.deepEqual(census(F + 21), { verify: 0, lift: 0 });
});

test('the kept checks are bounded, and the one used longest ago goes first', () => {
  const secret = b32(5);
  const key = schnorr.getPublicKey(secret);
  const msg = b32(6);
  const sig = schnorr.sign(msg, secret);
  let others = 0;
  const fill = (n) => {
    ops.say = true;                      // 8,192 real signatures would take the test a minute
    for (let i = 0; i < n; i++, others++) {
      const m = new Uint8Array(32);
      new DataView(m.buffer).setUint32(0, others);
      assert.equal(pageCurve.verify(sig, m, key), true);
    }
    ops.say = undefined;
  };
  const checks = () => { const from = { ...ops }; assert.equal(pageCurve.verify(sig, msg, key), true); return delta(from).verify; };

  assert.equal(checks(), 1);
  fill(4095);
  assert.equal(checks(), 0, '4096 answers are held');
  fill(1);
  assert.equal(checks(), 0, 'the one used since is not the oldest');
  fill(4096);
  assert.equal(checks(), 1, 'pushed out, and worked out again to the same answer');
});

test('a signature refused once is checked again: a check that failed by accident does not refuse it for the life of the tab', () => {
  const secret = b32(7), key = schnorr.getPublicKey(secret), msg = b32(8), sig = schnorr.sign(msg, secret);
  ops.say = false;
  assert.equal(pageCurve.verify(sig, msg, key), false);
  ops.say = undefined;
  assert.equal(pageCurve.verify(sig, msg, key), true);
});

// THE LOBBY OVER THAT CURVE (card #5985): fetchLobby with the page's own verify, and a verifyMany that does what the page's
// worker does with a batch. Two free rounds, each listed by the 7 seats its contract names.
const NOW = 1789200000000;
const seatSecrets = Array.from({ length: 7 }, (_, i) => b32(i + 41));
const seatKeys = seatSecrets.map((s) => schnorr.getPublicKey(s));
const seatUrls = seatKeys.map((_, i) => `http://seat${i}`);
const lobbyContracts = new Map([1000n, 2000n].map((ago) => {
  const committeeTimeMs = BigInt(NOW) - ago;
  const c = { networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7,
    gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH, committeeTimeMs, randomnessRule: 'bitcoin-block-hash',
    startTimeMs: committeeTimeMs + MIN_ENTRY_WINDOW_MS, entryCloseMs: committeeTimeMs + MIN_ENTRY_WINDOW_MS + 120000n,
    objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID,
    stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients),
    censusHeight: 900000, censusRoot: b32(2), stakeMsat: 0n, bondMinSats: 50000n, blockTicks: BLOCK_TICKS, exposureReference: 1000,
    corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: seatKeys };
  return [toHex(roundId(c)), encodeRoundContract(c)];
}));
const roundIds = [...lobbyContracts.keys()];

const listed = (seat, id, { joined = 1, names = [] } = {}) => ({ id, phase: 'open', assignedHere: true, joined, playing: 0, free: true, names,
  sig: toHex(schnorr.sign(lobbyListingId({ roundId: fromHex(id), nodePubkey: seatKeys[seat], nowMs: BigInt(NOW), phase: 'open', assignedHere: true, joined, playing: 0 }), seatSecrets[seat])) });
const answerOf = (seat, rounds) => ({ node: toHex(seatKeys[seat]), nowMs: String(NOW), rounds });
const honestAnswers = () => seatKeys.map((_, seat) => answerOf(seat, roundIds.map((id) => listed(seat, id))));
const fetcherFor = (answers) => async (url) => {
  const u = new URL(url);
  if (u.pathname === '/rounds') return new Response(JSON.stringify(answers[seatUrls.indexOf(u.origin)]));
  return new Response(lobbyContracts.get(u.searchParams.get('id')));
};
const workerCheck = async (list) => structuredClone(list).map((a) => pageCurve.verify(a.sig, a.msg, a.key));
const seen = (got) => ({ refused: got.refused, why: got.why, rows: got.rows.map((r) => ({ id: r.id, joinable: r.joinable, agree: r.signerNodesAgree,
  needed: r.needed, phase: r.phase, names: r.names, counts: r.said.map((c) => c.counts) })) });

test('ten lobby repaints check each seat\'s listing, and each name, once', async () => {
  const player = b32(61), playerKey = schnorr.getPublicKey(player);
  const name = (key, sign) => {
    const record = { roundId: fromHex(roundIds[0]), playerPubkey: key, identityPubkey: b32(62), name: '', atMs: BigInt(NOW) };
    return { record: toHex(encodeLobbyName(record)), sig: sign ? toHex(schnorr.sign(lobbyNameId(record), sign)) : '00'.repeat(64) };
  };
  const answers = honestAnswers();
  answers[0] = answerOf(0, [listed(0, roundIds[0], { names: [name(playerKey, player), name(b32(63), null)] }), listed(0, roundIds[1])]);
  const fetcher = fetcherFor(answers);
  let handed = 0;
  const from = { ...ops };
  for (let paint = 0; paint < 10; paint++) {
    const got = await fetchLobby({ nodes: seatUrls, fetcher, nowMs: NOW + paint * 1000, rereadMs: LOBBY_REREAD_MS, verify: pageCurve.verify,
      verifyMany: (list) => { handed += list.length; return workerCheck(list); } });
    assert.deepEqual(got.rows.map((r) => [r.signerNodesAgree, r.joinable, r.names.length]).sort((a, b) => b[2] - a[2]), [[7, true, 1], [7, true, 0]]);
  }
  assert.equal(handed, 140, 'every repaint still hands all 14 listings over');
  assert.equal(delta(from).verify, 25, '14 listings and a name once, the forged name at each repaint');
});

test('as listings change, every lobby read has the rows and refusals of a page that keeps no answer', async () => {
  const plain = (sig, msg, key) => { try { return schnorr.verify(sig, msg, key); } catch { return false; } };
  const honest = honestAnswers();
  const withSeat = (seat, answer) => honest.map((a, i) => (i === seat ? answer : a));
  const restated = withSeat(1, { ...honest[1], rounds: honest[1].rounds.map((x) => ({ ...x, joined: 9 })) });   // the same signature bytes
  const forged = withSeat(2, { ...honest[2], rounds: honest[2].rounds.map((x) => ({ ...x, sig: (x.sig[0] === '0' ? '1' : '0') + x.sig.slice(1) })) });
  const failing = async () => { throw new Error('the signature worker failed'); };
  const steps = [
    ['every seat honest', honest, workerCheck, 7],
    ['a seat states another count under the signature it had', restated, workerCheck, 6],
    ['and keeps stating it', restated, workerCheck, 6],
    ['it signs that count', withSeat(1, answerOf(1, roundIds.map((id) => listed(1, id, { joined: 9 })))), workerCheck, 7],
    ['a seat with a wrong signature', forged, workerCheck, 6],
    ['a seat that answers with another seat\'s listing', withSeat(3, honest[0]), workerCheck, 6],
    ['a worker that says false', honest, async (list) => list.map(() => false), 0],
    ['and an honest one after it', honest, workerCheck, 7],
    ['a failed worker: the page checks by itself', forged, failing, 6],
  ];
  for (const [what, answers, verifyMany, agree] of steps) {
    const read = (verify, many) => fetchLobby({ nodes: seatUrls, fetcher: fetcherFor(answers), nowMs: NOW, verify, verifyMany: many });
    const got = seen(await read(pageCurve.verify, verifyMany));
    assert.deepEqual(got.rows.map((r) => r.agree), [agree, agree], what);
    if (agree) assert.deepEqual(got, seen(await read(plain, null)), what);
  }
});
