// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #5006 (ruling #5242 Q2, interim until protocol 43): a Round Contract's optional tail is found from its end, by lengths and
// end markers. Until a forward-read tail replaces it, the ENCODER refuses every contract whose bytes would read back as another
// round, or as no round at all, and names the field to change ("choose another ..."). Nothing valid is lost: such bytes were never
// a round any node could read. The decoder is unchanged. A manifest's tail is read forward, marker by marker, so free bytes in it
// never move a field: shown here as well.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeRoundContract, decodeRoundContract, MARKET_KIND_MARKER, SOURCE_ROUND_MARKER, EVENT_MARKER, CREATOR_MARKER, RULES_MARKER } from '../src/contracts.js';
import { encodeManifest, decodeManifest, devKeySetId, RESULT_TYPE, PAYOUT_RULE, NO_PARENT } from '../src/manifest.js';
import { TWO_ZERO_VERSION } from '../src/constants.js';
import { toHex } from '../src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const contract = (v, over = {}) => ({ protocolVersion: v, networkId: b32(1), gameId: b32(2), configHash: b32(3), simCoreHash: b32(4),
  startTimeMs: 1000000n, entryCloseMs: 2000000n, objectionWindowMs: 600000n, custody: 'FEDERATION', federationId: b32(0xfe), stakeExpiryBlocks: 144,
  slashMinimumServed: 20, slashRemainder: 'SPLIT', donationSetId: b32(0xd0), censusHeight: 1000, censusConfirmations: 6, censusRoot: b32(2),
  committeeTimeMs: 0n, randomnessRule: 'bitcoin-block-hash', publicationRelays: ['wss://r.example'], gameVerifySlots: 7, settlementSlots: 7,
  stakeMsat: 0n, bondMinSats: 50000n, blockTicks: 10800, exposureReference: 0, corridorHalfWidth: 0, spawnFreeRadius: 0, timeFloor: 0, timeCeil: 0,
  minScore: 0, rankNumerator: 3, rankDenominator: 4, nodes: [b32(4)], ...over });
const keyEnding = (...tail) => { const k = b32(7); k.set(tail, 32 - tail.length); return k; };
const QUESTION = { question: 'Up?', outcomes: ['Up', 'Down'], resolveAtMs: 1n };
const TAIL = ['startDeadlineTicks', 'seriesId', 'roundIndex', 'rules', 'creatorPubkey', 'sourceRoundId', 'marketKind', 'event'];
const show = (x) => JSON.stringify(x ?? null, (k, v) => (v instanceof Uint8Array ? toHex(v) : typeof v === 'bigint' ? String(v) : v));
const tailOf = (c) => TAIL.map((f) => {
  if (f === 'startDeadlineTicks' && c[f] === 900) return 'null';
  if (f === 'event' && c[f]) { const e = c[f]; return show({ q: e.question, o: e.outcomes, t: e.resolveAtMs, s: e.scalar ?? null, a: e.allBonded === true }); }
  return show(c[f]);
});

test('#5006 a start deadline and a creator key that both end in the source round marker: refused by name, not written as bytes no node reads', () => {
  for (const v of [6, 39, 40, 41]) {
    const c = contract(v, { startDeadlineTicks: 0x0c00 | SOURCE_ROUND_MARKER, creatorPubkey: keyEnding(SOURCE_ROUND_MARKER) });
    assert.throws(() => encodeRoundContract(c), /would read back as another round.*choose another (creator key|start deadline)/, `v${v}`);
    // either one changed and the round is written and reads back
    for (const fix of [{ startDeadlineTicks: 0x0c01 }, { creatorPubkey: keyEnding(1) }]) {
      const ok = { ...c, ...fix }, back = decodeRoundContract(encodeRoundContract(ok));
      assert.deepEqual(tailOf(back), tailOf(ok), `v${v} ${Object.keys(fix)}`);
    }
  }
});

test('#5006 a creator key ending like a market kind beside a question: refused by name (it slipped past the kind check)', () => {
  for (const v of [40, 41]) {
    const k = keyEnding(MARKET_KIND_MARKER, 1, MARKET_KIND_MARKER);
    assert.throws(() => encodeRoundContract(contract(v, { creatorPubkey: k, event: QUESTION })), /would read back as another round.*choose another creator key/, `v${v}`);
    // the same key alone: the existing refusal, now naming the field to change
    assert.throws(() => encodeRoundContract(contract(v, { creatorPubkey: k })), /another market kind.*choose another creator key/, `v${v}`);
    // with its kind named it reads right, question or not
    for (const extra of [{}, { event: QUESTION }]) {
      const c = contract(v, { creatorPubkey: k, marketKind: 'pool', ...extra });
      assert.deepEqual(tailOf(decodeRoundContract(encodeRoundContract(c))), tailOf(c));
    }
  }
  // below 40 no kind is looked for: the same key is a key
  const c = contract(39, { creatorPubkey: keyEnding(MARKET_KIND_MARKER, 1, MARKET_KIND_MARKER) });
  assert.deepEqual(tailOf(decodeRoundContract(encodeRoundContract(c))), tailOf(c));
});

test('#5006 every tail field, every version: the encoder writes only what reads back as the round it names, or refuses by name', () => {
  const MARK = [CREATOR_MARKER, RULES_MARKER, EVENT_MARKER, SOURCE_ROUND_MARKER, MARKET_KIND_MARKER, 1, 2];
  let seed = 5006;
  const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
  const byte = () => (rnd(4) ? MARK[rnd(MARK.length)] : rnd(256));
  const key = () => { const k = new Uint8Array(32); for (let i = 0; i < 32; i++) k[i] = byte(); k[0] |= 0x10; return k; };
  const u64 = () => { let x = 0n; for (let i = 0; i < 8; i++) x = (x << 8n) | BigInt(byte()); return x; };
  let written = 0, refused = 0;
  for (const v of [3, 4, 6, 23, 39, 40, 41]) for (let i = 0; i < 2500; i++) {
    const c = contract(v);
    if (rnd(2)) c.startDeadlineTicks = rnd(2) ? (0x0c00 | MARK[rnd(5)]) : 1 + rnd(10000);
    const series = rnd(3) === 0;
    if (series) { c.seriesId = key(); c.roundIndex = ((byte() << 24) | (byte() << 16) | (byte() << 8) | byte()) >>> 0; }
    if (v >= 3 && rnd(2)) c.rules = { equivocation: key(), noQuorum: key(), finality: key(), slashing: key(), disconnect: byte(), claimWindowDays: (byte() << 8) | byte(), bondMinGameVerifySats: u64(), bondMinSettlementSats: u64() };
    if (v >= 3 && rnd(3)) c.creatorPubkey = rnd(3) ? key() : keyEnding(...[[MARKET_KIND_MARKER, 1 + rnd(2), MARKET_KIND_MARKER], [SOURCE_ROUND_MARKER], [EVENT_MARKER]][rnd(3)]);
    const asks = v >= 4 && !series && rnd(4) === 0;
    if (v >= 6 && !series && !asks && rnd(3) === 0) c.sourceRoundId = key();
    if (v >= 40 && rnd(3) === 0) c.marketKind = rnd(2) ? 'book' : 'pool';
    if (asks) c.event = { ...QUESTION, resolveAtMs: BigInt(rnd(1e9)) };
    let bytes;
    try { bytes = encodeRoundContract(c); } catch (e) {
      assert.match(e.message, /would read back as another round.*choose another (creator key|start deadline|series|rules|source round)/, `v${v} ${e.message}`);
      refused++; continue;
    }
    let back;
    assert.doesNotThrow(() => { back = decodeRoundContract(bytes); }, `v${v}: written bytes no node reads`);
    assert.deepEqual(tailOf(back), tailOf(c), `v${v}: written bytes read back as another round`);
    assert.equal(toHex(encodeRoundContract(back)), toHex(bytes), 'what reads back writes back the same');
    written++;
  }
  assert.ok(written > 10000 && refused > 0, `${written} written, ${refused} refused`);
});

test('#5006 a manifest\'s tail is read forward: free bytes full of tail markers never move a field', () => {
  const FILL = [0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x08, 0x09, 0x0a, 0x0b, 0x0e, 0x0f, 0x10];
  // an attested market with terms, draw and backup attestors, its keys and signature made of markers
  for (const f of FILL) {
    const keys = [b32(f), b32(f + 0x20), b32(f + 0x40)];
    const m = { gameName: 'tail-5006', gameDevPubkey: b32(f), version: 1, parentManifestId: NO_PARENT, resultType: RESULT_TYPE.ATTESTED,
      cores: [], runTicksMax: 0, roundPeriodMs: 0n, payoutRule: PAYOUT_RULE.PARI_MUTUEL, rankNumerator: 0, rankDenominator: 0, minScore: 0,
      clients: [b32(f)], gameDonationSetId: b32(f), outcomes: ['up', 'down'], attestors: keys, attestThreshold: 2,
      marketTerms: { nodeFeeBps: 40, donationBps: 60, question: '\x01\x04?', resolveAfterCloseMs: 900000n, deadlineAfterResolveMs: 600000n, sourceRule: 'm' },
      backupAttestors: { attestors: [b32(f + 0x60), b32(f + 0x70)], threshold: 2 }, signature: new Uint8Array(64).fill(f) };
    const bytes = encodeManifest(m), back = decodeManifest(bytes);
    assert.equal(toHex(encodeManifest(back)), toHex(bytes));
    assert.equal(show(back.marketTerms), show(m.marketTerms));
    assert.equal(show(back.backupAttestors), show(m.backupAttestors));
    for (const k of ['template', 'gameSource', 'scalar', 'attestDraw', 'source', 'items', 'info', 'duty', 'roundFacts', 'requiredProtocolVersion', 'devKeySet']) assert.equal(back[k], undefined, `${k} read from free bytes`);
  }
  // a key-set manifest naming its required version, its set's keys and signatures made of markers
  for (const f of FILL) {
    const set = { threshold: 2, keys: [b32(f), b32(f + 0x20), b32(f + 0x40)] };
    const m = { gameName: 'tail-5006', version: 1, parentManifestId: NO_PARENT, resultType: RESULT_TYPE.REPLAY,
      cores: [{ hash: b32(f), configs: [b32(f)] }], runTicksMax: 600, roundPeriodMs: 0n, payoutRule: PAYOUT_RULE.RANK_CURVE, rankNumerator: 3, rankDenominator: 4,
      minScore: 1, clients: [b32(f)], gameDonationSetId: b32(f), requiredProtocolVersion: TWO_ZERO_VERSION, gameDevPubkey: devKeySetId(set), devKeySet: set,
      signatures: [{ index: 0, signature: new Uint8Array(64).fill(f) }, { index: 1, signature: new Uint8Array(64).fill(f) }] };
    const bytes = encodeManifest(m), back = decodeManifest(bytes);
    assert.equal(toHex(encodeManifest(back)), toHex(bytes));
    for (const k of ['requiredProtocolVersion', 'devKeySet', 'signatures']) assert.equal(show(back[k]), show(m[k]), k);
    for (const k of ['items', 'info', 'duty', 'roundFacts', 'payoutShares', 'handover']) assert.equal(back[k], undefined, `${k} read from free bytes`);
  }
});
