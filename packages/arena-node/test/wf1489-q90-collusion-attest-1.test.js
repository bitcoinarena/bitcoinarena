// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 q90 (collusion and chains, attestations/markets): THE #3260 FIX STOPS AT SCALAR MARKETS - ONE ATTESTOR OF THE LIVE
// 2-of-3 UP/DOWN MARKET STILL VOIDS A NEAR-TIE ROUND BY CO-SIGNING BOTH HONEST OUTCOMES.
// btc-updown-15m (btc-updown/plugin/updown-tn4-manifest.js) is an INDEX market, 2 of 3 fixed attestors; A and B read Coinbase/Kraken/
// Bitstamp, C reads Gemini/Coinbase/Kraken, each on its own 10 s clock. On a near tie (end price within cents of the price to beat) the
// honest A reads Up and the honest B reads Down - both words are public on GET /attestation?round=. Attestor C signs BOTH bodies:
// {A,C} Up and {B,C} Down each carry the threshold, both stand at every seat (attestationStands, attestationTimely), and the seat's
// market state (game-market.js marketStateOf -> attested.js marketTransition) turns VOID 'dispute'. withoutEquivocators (#3260,
// protocol 33) runs only for value attestations; marketStateOf passes attestThreshold null for an index market.
// Chain with a colluding player: the player stakes on a side; C waits for the window's end, sees which side won, and on a near tie
// where the player lost posts both attestations - stake and fee back to the player, the honest winners paid nothing. A free option
// paid by the honest counterparties, exactly the #3260 harm, on the market that is live.
// SAFE: one attestor that signed both outcomes of one round is an equivocator; its signature counts toward neither, and the round
// does not go VOID 'dispute' on two attestations that share it (as #3260 rules for scalar rounds).
// RULED #4423 (kanban #4182): 2.0 only, version 40; 1.9 (and every round below 40) unchanged - the second test holds that.
import test from 'node:test';
import assert from 'node:assert/strict';
import { sign } from 'node:crypto';
import { attestorKey, attestWindow, combine, wordToJson, wordFromJson, verifyEd25519Word } from '../../arena-attestor/src/attestor.js';
import { attestationStands, attestationTimely, attestationBodyId, decodeAttestation, roundTermsOf } from '../../arena-protocol/src/attested.js';
import { decodeManifest } from '../../arena-protocol/src/manifest.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { DISJOINT_RULES_VERSION, TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';
import { UPDOWN_TN4_MANIFEST_HEX } from '../../btc-updown/plugin/updown-tn4-manifest.js';
import { marketStateOf } from '../src/game-market.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const A = attestorKey(b32(0x41)), B = attestorKey(b32(0x42)), C = attestorKey(b32(0x43));
// the live market's manifest in every term (2 of 3, Up/Down, its terms and 15 min grid) - only its three attestor keys are ours
const LIVE = decodeManifest(fromHex(UPDOWN_TN4_MANIFEST_HEX));
const MANIFEST = { ...LIVE, attestors: [A.pubkey, B.pubkey, C.pubkey] };

const ROUND = b32(0x77);
const PERIOD = LIVE.roundPeriodMs;                       // 900 000
const END = 1788203700000n - (1788203700000n % PERIOD);  // a close on the grid
const window = { startMs: END - PERIOD, endMs: END };
const CONTRACT_OF = (v) => ({ entryCloseMs: END, objectionWindowMs: 600000n, protocolVersion: v });

// readings every 10 s from 2 min before the start to the end; flat at 10,250,000 cents - B's last two readings one cent lower
const samplesOf = (phase, endDip) => {
  const out = [];
  for (let t = window.startMs - 120000n + phase; t < END; t += 10000n) out.push({ atMs: t, price: t > END - 25000n ? 10250000n - endDip : 10250000n });
  return out;
};

function nearTie(CONTRACT) {
  assert.equal(MANIFEST.attestThreshold, 2);
  const a = attestWindow({ samples: samplesOf(0n, 0n), roundId: ROUND, window, attestor: A });
  const b = attestWindow({ samples: samplesOf(4000n, 1n), roundId: ROUND, window, attestor: B });
  assert.ok(a.ok && b.ok, `${a.why || ''} ${b.why || ''}`);
  console.log(`  honest A reads ${a.label} (beat ${a.priceToBeat}, end ${a.endPrice}); honest B reads ${b.label} (beat ${b.priceToBeat}, end ${b.endPrice})`);
  assert.notEqual(a.body.outcome, b.body.outcome, 'a near tie: the two honest attestors read different outcomes');
  // their public words (GET /attestation?round=); C signs each honest body with its own key
  const wa = wordFromJson(wordToJson(a)), wb = wordFromJson(wordToJson(b));
  const cWord = (w) => ({ body: w.body, key: toHex(C.pubkey), signature: toHex(new Uint8Array(sign(null, Buffer.from(attestationBodyId(w.body)), C.key))) });
  const up = combine([wa, cWord(wa)], { manifest: MANIFEST });
  const down = combine([wb, cWord(wb)], { manifest: MANIFEST });
  assert.ok(up && down, 'C combines both');
  // both stand and are timely at a seat (the POST /outcome checks, server.js holdOutcome)
  for (const att of [up, down]) {
    const x = decodeAttestation(att.bytes);
    const st = attestationStands(x, { manifest: MANIFEST, roundIdBytes: ROUND, verify: verifyEd25519Word, round: CONTRACT });
    assert.ok(st.ok, st.why);
    const tm = attestationTimely(x, { entryCloseMs: END, nowMs: END + 20000n, terms: roundTermsOf(MANIFEST, CONTRACT), window });
    assert.ok(tm.ok, tm.why);
  }
  // the seat holds both (store.js outcome_attestations rows) and reads its market state
  const rows = [{ bytes: up.bytes, received_ms: Number(END) + 20000 }, { bytes: down.bytes, received_ms: Number(END) + 21000 }];
  const store = { outcomeAttestations: () => rows, gameOutcomes: () => [] };
  const s = marketStateOf(store, ROUND, { contract: CONTRACT, manifest: MANIFEST, nowMs: Number(END) + 22000 });
  console.log(`  MEASURED v${CONTRACT.protocolVersion}: market state after C posts {A,C} ${a.label} and {B,C} ${b.label}: ${s.state}${s.reason ? ` (${s.reason})` : ''}; equivocators ${JSON.stringify(s.equivocators || [])}`);
  return { s, store };
}

test('one attestor co-signing both honest outcomes of a near-tie Up/Down round does not void it (version 40)', () => {
  const CONTRACT = CONTRACT_OF(TWO_ZERO_VERSION);
  const { s } = nearTie(CONTRACT);
  assert.notEqual(s.state, 'VOID', `one attestor of 3 voided the round by signing both outcomes: ${s.why}`);
  assert.deepEqual(s.equivocators, [toHex(C.pubkey)], 'C is the equivocator');
});

test('below version 40 the index market reads as before (1.9 unchanged, RULED #4423): the shared signer still makes a dispute', () => {
  const { s } = nearTie(CONTRACT_OF(DISJOINT_RULES_VERSION));
  assert.equal(s.state, 'VOID');
  assert.equal(s.reason, 'dispute');
});
