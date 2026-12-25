// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import './held-games-3967.js';   // kanban #3967: the page has read its games (signed manifests, census listing)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sign as edSign, generateKeyPairSync, verify as edVerify, createPublicKey } from 'node:crypto';
import { marketForRound, checkAttestation, checkMarketOutcome, marketLines } from '../src/market.js';
import { MARKET } from '../../arena-node/test/plugins/market/index.js';
import { encodeAttestation, attestationBodyId, pariMutuelTable } from '../../arena-protocol/src/attested.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { encodeManifest, manifestBodyId, gameIdOf, RESULT_TYPE, PAYOUT_RULE, NO_PARENT, SCALAR_SIDES } from '../../arena-protocol/src/manifest.js';
import { encodeValueAttestation, valueAttestationBodyId } from '../../arena-protocol/src/scalar.js';
import { roundId } from '../../arena-protocol/src/contracts.js';
import { SCALAR_VERSION } from '../../arena-protocol/src/constants.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const ROUND_ID = b32(0x77);
const CONTRACT = { gameId: MARKET.registration.gameId, simCoreHash: b32(0), configHash: b32(0), networkId: NETWORK_ID_REGTEST, stakeMsat: 1_000_000n };
const signBody = (body, keys) => ({ ...body, signatures: keys.map((k) => ({ key: k.pubkey, signature: new Uint8Array(edSign(null, Buffer.from(attestationBodyId(body)), k.key)) })) });
const asJson = (t) => JSON.parse(JSON.stringify(t, (k, v) => (typeof v === 'bigint' ? String(v) : v)));
const entries = [{ entryId: 'aa'.repeat(32), stakeMsat: 1_000_000n, feeMsat: 50_000n, donationMsat: 50_000n, pick: 0 },
  { entryId: 'bb'.repeat(32), stakeMsat: 1_000_000n, feeMsat: 50_000n, donationMsat: 50_000n, pick: 1 }];
async function setup() {
  const market = marketForRound(CONTRACT);
  const rid = toHex(ROUND_ID);
  const [A0, , A2] = MARKET.attestors;
  const check = await checkAttestation({ attestationHex: toHex(encodeAttestation(signBody({ roundId: ROUND_ID, outcome: 0, observedAtMs: 1n }, [A0, A2]))), market, roundIdHex: rid });
  assert.equal(check.verified, true); assert.equal(check.outcome, 0);
  return { market, rid, check };
}

// kanban #1615 refute: the guard compares row.won === true, the result branches read row.won by truthiness. A seat's JSON table
// with won: "true" (or 1) for the loser passes the guard and the loser reads "you won" under "verified" - the original attack.
test('the loser (pick 1, verified outcome 0) is never told he won, whatever truthy won a seat writes', async () => {
  const { market, rid, check } = await setup();
  for (const w of ['true', 1, 'yes']) {
    const t = asJson(pariMutuelTable({ entries, outcome: 1 }));
    for (const r of t.rows) r.won = r.won ? w : false;
    const [line] = marketLines({ picks: [{ roundIdHex: rid, entryIdHex: 'bb'.repeat(32), market, pick: 1, stakeMsat: 1_000_000n, entryCloseMs: 0 }],
      outcomes: new Map([[rid, { state: 'ATTESTED', label: 'x', final: true, table: t, check }]]) });
    console.log('  won=' + JSON.stringify(w) + ' LINE:', line.state, line.text);
    assert.notEqual(line.state, 'won', 'won=' + JSON.stringify(w) + ': ' + line.text);
    assert.doesNotMatch(line.text, /you won/);
  }
});

// kanban #1615 refute: the guard skips scalar markets (`!p.market.scalar`), so a scalar line still takes its share from one seat's
// table. The verified value is the LOW bound (80,000.00 USD): LONG is paid 0 of its net. A seat's table pays LONG everything.
const edKey = () => { const { privateKey, publicKey } = generateKeyPairSync('ed25519'); return { key: privateKey, pub: new Uint8Array(publicKey.export({ type: 'spki', format: 'der' }).subarray(-32)) }; };
const verifyEd = (sig, digest, key) => edVerify(null, Buffer.from(digest), createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(key)]), format: 'der', type: 'spki' }), Buffer.from(sig));
const signed = (dev, b) => ({ ...b, signature: new Uint8Array(edSign(null, Buffer.from(manifestBodyId(b)), dev.key)) });
const BASE = {
  networkId: b32(0x4e), configHash: b32(0x43), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: b32(0x67), simCoreHash: b32(1),
  startTimeMs: 1788200000000n, entryCloseMs: 1788200060000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20,
  slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: b32(0xd0),
  censusHeight: 964900, censusRoot: b32(2), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 100000n,
  blockTicks: 9000, exposureReference: 12451840, corridorHalfWidth: 3014656, spawnFreeRadius: 1441792, timeFloor: 16384, timeCeil: 98304,
  minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [b32(4), b32(7), b32(9)],
};
const MARKET_BODY = { version: 1, parentManifestId: NO_PARENT, resultType: RESULT_TYPE.ATTESTED, cores: [], runTicksMax: 0, roundPeriodMs: 0n,
  payoutRule: PAYOUT_RULE.PARI_MUTUEL, rankNumerator: 0, rankDenominator: 0, minScore: 0, clients: [], gameDonationSetId: b32(0xd0) };

// ---- A SCALAR MARKET ---------------------------------------------------------------------------------------------------------
const DEV = edKey();
const ATTESTORS = [edKey(), edKey(), edKey()].sort((x, y) => Buffer.compare(Buffer.from(x.pub), Buffer.from(y.pub)));
const SCALAR_M = signed(DEV, { ...MARKET_BODY, gameName: 'btc-at-18', gameDevPubkey: DEV.pub, outcomes: [...SCALAR_SIDES], attestors: ATTESTORS.map((a) => a.pub),
  attestThreshold: 2, scalar: { low: 8000000n, high: 9000000n, unit: 'USD cents' }, requiredProtocolVersion: SCALAR_VERSION,
  marketTerms: { nodeFeeBps: 100, donationBps: 50, question: 'BTC/USD at 18:00 UTC?', resolveAfterCloseMs: 3600000n, deadlineAfterResolveMs: 3600000n, sourceRule: 'median, cents' } });
const SCALAR_ROUND = { ...BASE, protocolVersion: SCALAR_VERSION, gameId: gameIdOf(SCALAR_M), simCoreHash: new Uint8Array(32), configHash: new Uint8Array(32), nodes: [] };
const SCALAR_RID = roundId(SCALAR_ROUND);
const valueAtt = (value, by, rid = SCALAR_RID) => {
  const body = { roundId: rid, value, observedAtMs: 1788203660000n };
  return toHex(encodeValueAttestation({ ...body, signatures: by.map((a) => ({ key: a.pub, signature: new Uint8Array(edSign(null, Buffer.from(valueAttestationBodyId(body)), a.key)) })) }));
};

test('a scalar pick at the low bound is never told LONG gained, whatever one seat\'s table says', async () => {
  const market = marketForRound({ gameId: SCALAR_ROUND.gameId }, { manifestBytes: encodeManifest(SCALAR_M) });
  const rid = toHex(SCALAR_RID);
  const ok = await checkMarketOutcome({ outcome: { attestation: valueAtt(8000000n, ATTESTORS.slice(0, 2)) }, market, roundIdHex: rid, verify: verifyEd });
  assert.equal(ok.verified, true, ok.why);
  const pick = { roundIdHex: rid, entryIdHex: 'e1'.repeat(32), market, pick: 0, stakeMsat: '100000', entryCloseMs: '1' };
  const lineOf = (table) => marketLines({ picks: [pick], outcomes: new Map([[rid, { state: 'ATTESTED', label: 'LONG', final: true, table, check: ok }]]), nowMs: 2 })[0];
  // two entries of 100,000 msat, fees 100 + 50 bps: at the low bound the rule pays LONG nothing and SHORT the pool
  const whole = (longPaid, shortPaid) => ({ refunded: false, rows: [[0, 'e1', longPaid], [1, 'e2', shortPaid]].map(([side, id, paid]) => (
    { entryId: id.repeat(32), pick: side, stakeMsat: '100000', feeMsat: '1500', donationMsat: '0', netMsat: '98500', payoutMsat: paid, won: paid !== '0' })) });
  // the honest table is shown as the result: the line below is refused for what the forged table says, not for this fixture
  const said = lineOf(whole('0', '197000'));
  assert.equal(said.state, 'settled', said.text);
  assert.equal(said.payoutMsat, '0');
  const forged = lineOf(whole('197000', '0'));
  assert.equal(forged.state, 'unverified', 'forged scalar gain shown as verified: ' + forged.text);
  assert.match(forged.text, /not the one the verified outcome pays/);
  const bare = { refunded: false, rows: [{ entryId: 'e1'.repeat(32), netMsat: '98500', payoutMsat: '197000', won: true },
    { entryId: 'e2'.repeat(32), netMsat: '98500', payoutMsat: '0', won: false }] };
  const line = lineOf(bare);
  console.log('  LINE:', line.state, line.text);
  // at the low bound LONG's share of the pool is 0: no verified line may say LONG got back more than its net
  assert.equal(line.state, 'unverified', 'forged scalar gain shown as verified: ' + line.text);
});
