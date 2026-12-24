// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A MARK BARS ONLY A KEY WHOSE BOND WAS SLASHED (kanban #7118): from protocol 42 a SERVED_FOREIGN_FILE mark counts only in a transaction whose input 0
// spends a template-3 bond of the very key it names through that bond's slash leaf, a bond the census knows, spent or not. Every census here is derived
// as a seat derives it (roster.js censusOfView), from whole blocks and from the seat's index, and both must give one root.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openArenaIndex } from '../src/arena-index.js';
import { bondKeyOf } from '../src/bond-withdraw.js';
import { tweakPoint } from '../src/curve.js';
import { censusOfView } from '../src/roster.js';
import { advertId } from '../../arena-protocol/src/advert.js';
import { arbitrationCommitment } from '../../arena-protocol/src/arbitration-tx.js';
import { controlBlockFor, slashStartLeaf } from '../../arena-protocol/src/bond-script.js';
import { scriptPathWitness, serializeSpend } from '../../arena-protocol/src/bond-spend.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { taggedHash, toHex } from '../../arena-protocol/src/hash.js';
import { slashMark } from '../../arena-protocol/src/served-file.js';
import { bondPresigDigest, signSlashPresig } from '../../arena-protocol/src/slash-presig.js';
import { buildSlashStart, slashStartDigest } from '../../arena-protocol/src/slash-start.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { advertUpdateTransaction, bondTransaction } from '../../arena-protocol/tools/bond.js';
import { chainOf } from '../../arena-protocol/tools/chainview.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const p2tr = (n) => Uint8Array.from([0x51, 0x20, ...b32(n)]);
const secretOf = (n) => taggedHash('ARENA/test/SlashMarkBond', Uint8Array.of(n));
const keyOf = (n) => schnorr.getPublicKey(secretOf(n));
const ACCUSED = 1, OTHER = 2, CENSUS_KEY = 99, STRANGE_CENSUS_KEY = 98;
const BONDED = 10, STARTED = 45, TIP = 60, FIRST_TS = 1788700000000n;

/** A template-3 bond of node `n`, its creation body signed. `previous` names its funding outpoint, so no two are one transaction. */
function bondOf(n, previous, { censusSecret = secretOf(CENSUS_KEY), outputKey = null } = {}) {
  const nodeKey = keyOf(n), censusKey = schnorr.getPublicKey(censusSecret);
  const advert = { nodePubkey: nodeKey, operatorId: `op${n}`, protocolVersions: [41, 42], hostedGames: [NEXTBLOCK_GAME_ID], roles: ['game', 'settlement'], endpoint: `ws://node${n}`,
    region: 'eu-west', capacityClass: 1, softwareHash: b32(2), settlementCapabilities: 0, lightningCapabilities: 0, bondTxid: new Uint8Array(32), bondVout: 0, bondScriptTemplateVersion: 3,
    bondMaturityHeight: 400, censusKey, ownerPubkey: nodeKey, payoutPubkey: b32(3), guardianOf: [], timestamp: FIRST_TS };
  const built = bondKeyOf(nodeKey, advert.bondMaturityHeight, 'regtest', censusKey, nodeKey);
  const raw = bondTransaction(advert, { outputKey: outputKey || built.outputKey, previousTxid: b32(previous), signature: schnorr.sign(advertId(advert), secretOf(n)) });
  const tx = parseTransaction(raw), bond = { txid: tx.txid, vout: 0, value: tx.outputs[0].value, script: tx.outputs[0].script };
  const presigned = bondPresigDigest({ bond, advert, networkId: NETWORK_ID_REGTEST, tweakPoint });
  assert.equal(presigned.ok, true, presigned.why);
  return { n, advert, raw, bond, censusSecret, holdScript: presigned.hold.script, presig: signSlashPresig(presigned.digest, (d) => schnorr.sign(d, secretOf(n))),
    control: controlBlockFor('slash', built).controlBlock };
}
const updateOf = (b, over, previous) => {
  const advert = { ...b.advert, ...over };
  return advertUpdateTransaction(advert, { bondTxid: b.bond.txid, signature: schnorr.sign(advertId(advert), secretOf(b.n)), previousTxid: b32(previous) });
};

const markOf = (n) => slashMark({ key: keyOf(n) });
const slashWitness = (b, signature = new Uint8Array(64)) => scriptPathWitness({ stack: [signature, b.presig], script: slashStartLeaf(b.advert.nodePubkey, b.advert.censusKey), controlBlock: b.control });
/** The start of `b` as a filer builds it, both signatures real. `annex` is appended after: a census reads past it and checks no signature. */
function startOf(b, { hint = markOf(b.n), annex = null } = {}) {
  const { tx, prevouts } = buildSlashStart({ bond: b.bond, holdScript: b.holdScript, proofId: b32(3), slashHeight: 40, hint, fee: { txid: b32(0xf0), vout: 0, value: 700n, script: p2tr(0x44) } });
  const signed = schnorr.sign(slashStartDigest({ tx, prevouts, nodeKey: b.advert.nodePubkey, censusKey: b.advert.censusKey }), b.censusSecret);
  const witness = slashWitness(b, signed);
  return serializeSpend({ ...tx, witnesses: [annex ? [...witness, annex] : witness, [new Uint8Array(64)]] });
}
/** Any other transaction carrying the accused's mark: `spends` its inputs' outpoints, `witnesses` what each shows. */
const marked = (spends, witnesses) => serializeSpend({ inputs: spends.map((o) => ({ txid: o.txid, vout: o.vout, sequence: 0xfffffffd })),
  outputs: [{ value: 1000n, script: p2tr(9) }, arbitrationCommitment(b32(3), 40, markOf(ACCUSED))], witnesses });

const slashed = bondOf(ACCUSED, 0xa1), kept = bondOf(ACCUSED, 0xa2), other = bondOf(OTHER, 0xa3);
const presigned = (b, previous, ts) => updateOf(b, { slashPresig: b.presig, timestamp: FIRST_TS + ts }, previous);
/** Two bonds of the accused and one of another node, all counted: the accused stays in by `kept` whatever happens to `slashed`, unless its key is barred. */
const BASE = { [BONDED]: [slashed.raw, kept.raw, other.raw], [BONDED + 2]: [presigned(slashed, 0xb1, 1n), presigned(kept, 0xb2, 2n), presigned(other, 0xb3, 1n)] };

const filler = (h) => serializeSpend({ inputs: [{ txid: b32(0xe0), vout: h, sequence: 0xffffffff }], outputs: [{ value: 5000n, script: p2tr(8) }], witnesses: [[new Uint8Array(64)]] });
const chainWith = (...puts) => chainOf(Array.from({ length: TIP + 1 }, (_, h) => ({ transactions: [filler(h), ...puts.flatMap((put) => put[h] || [])] })), 0);
const contractAt = (censusHeight, protocolVersion) => ({ gameId: NEXTBLOCK_GAME_ID, bondMinSats: 50000n, protocolVersion, networkId: NETWORK_ID_REGTEST, censusHeight, censusConfirmations: 6 });
const standingKeys = [{ epoch: 0, publicKey: keyOf(CENSUS_KEY), height: 0 }];
const censusOf = (view, contract) => {
  const c = censusOfView(view, contract, { standingKeys });
  assert.equal(c.ok, true, c.why);
  return c;
};
/** The nodes a census counts and the ones it bars, from whole blocks and from the index alike. */
function read(view, { at = STARTED + 5, version = 42 } = {}) {
  const contract = contractAt(at, version), whole = censusOf(view, contract);
  const index = openArenaIndex({ network: 'regtest' });
  view.blocks.forEach((b, h) => { const added = index.addBlock(h, b); assert.equal(added.ok, true, added.why); });
  assert.equal(toHex(censusOf(index.viewOf(0, TIP), contract).root), toHex(whole.root), 'the index and whole blocks give one root');
  return outcome(whole);
}
const namesOf = (entries) => [...new Set(entries.map((e) => toHex(e.pubkey)))].map((k) => (k === toHex(keyOf(ACCUSED)) ? 'accused' : 'other')).sort();
const outcome = (census) => ({ counted: namesOf(census.entries), barred: namesOf(census.excluded.filter((e) => e.step === 'barred')) });
const NOBODY = { counted: ['accused', 'other'], barred: [] };
const THE_ACCUSED = { counted: ['other'], barred: ['accused'] };

test('kanban #7118: a marked start of the accused\'s own bond bars its key at m + 5, every bond of it, and no other key', () => {
  assert.deepEqual(read(chainWith(BASE)), NOBODY, 'a chain that does not hold the start');
  const view = chainWith(BASE, { [STARTED]: [startOf(slashed)] });
  assert.deepEqual(read(view, { at: STARTED + 4 }), NOBODY, 'five blocks deep');
  assert.deepEqual(read(view, { at: STARTED + 5 }), THE_ACCUSED, 'six blocks deep');
});

test('kanban #7118: below 42 a mark bars nobody', () => {
  assert.deepEqual(read(chainWith(BASE, { [STARTED]: [startOf(slashed)] }), { version: 41 }), NOBODY);
});

test('kanban #7118: no true start is lost', async (t) => {
  const start = startOf(slashed);
  const holdSpent = serializeSpend({ inputs: [{ txid: parseTransaction(start).txid, vout: 0, sequence: 24 }], outputs: [{ value: 1000n, script: p2tr(9) }], witnesses: [[new Uint8Array(64)]] });
  const sameBlock = bondOf(ACCUSED, 0xa4), later = bondOf(ACCUSED, 0xa5);
  const cases = {
    'with an annex': { [STARTED]: [startOf(slashed, { annex: Uint8Array.of(0x50, 1, 2) })] },
    'its bond updated since': { 20: [updateOf(slashed, { endpoint: 'ws://moved', timestamp: FIRST_TS + 5n }, 0xb4)], [STARTED]: [start] },
    'in the block of its bond': { [STARTED]: [sameBlock.raw, startOf(sameBlock)] },
    'its hold output spent since': { 30: [start], [STARTED]: [holdSpent] },
    'a bond of that key made after it': { 20: [start], 30: [later.raw], 31: [presigned(later, 0xb5, 6n)] },
  };
  for (const [name, put] of Object.entries(cases)) await t.test(name, () => assert.deepEqual(read(chainWith(BASE, put)), THE_ACCUSED));
});

test('kanban #7118: a mark in any other transaction bars nobody', async (t) => {
  const payment = { txid: b32(0xc1), vout: 0 };
  const lookalike = bondOf(ACCUSED, 0xa6, { outputKey: b32(0x77) });
  const strangeKey = bondOf(ACCUSED, 0xa7, { censusSecret: secretOf(STRANGE_CENSUS_KEY) });
  const otherLeafVersion = slashWitness(slashed).with(-1, Uint8Array.from([0xc2, ...slashed.control.slice(1)]));
  const cases = {
    'an ordinary payment': { [STARTED]: [marked([payment], [[new Uint8Array(64)]])] },
    'an output that is no bond, showing the slash leaf': { [STARTED]: [marked([payment], [slashWitness(slashed)])] },
    'an output that is no bond, showing the slash leaf under another leaf version': { [STARTED]: [marked([payment], [otherLeafVersion])] },
    'an output that names the accused and is not its bond script': { 20: [lookalike.raw], [STARTED]: [marked([lookalike.bond], [slashWitness(lookalike)])] },
    'a bond of that key under a census key that does not stand': { 20: [strangeKey.raw], [STARTED]: [startOf(strangeKey)] },
    'a key-path spend of the accused\'s bond': { [STARTED]: [marked([slashed.bond], [[new Uint8Array(64)]])] },
    'a start of another key\'s bond': { [STARTED]: [startOf(other, { hint: markOf(ACCUSED) })] },
    'a spend of the accused\'s bond that is not input 0': { [STARTED]: [marked([payment, slashed.bond], [[new Uint8Array(64)], slashWitness(slashed)])] },
    'a start with no mark': { [STARTED]: [startOf(slashed, { hint: new TextEncoder().encode('arena') })] },
  };
  for (const [name, put] of Object.entries(cases)) await t.test(name, () => assert.deepEqual(read(chainWith(BASE, put)), NOBODY));
});

test('kanban #7118: a view that begins after the slashed bond was made does not know that bond, so the mark bars nobody there', () => {
  const whole = chainWith({ 5: [slashed.raw], 20: [kept.raw, other.raw], 21: [presigned(kept, 0xb2, 2n), presigned(other, 0xb3, 1n)], [STARTED]: [startOf(slashed)] });
  const contract = contractAt(STARTED + 5, 42);
  assert.deepEqual(outcome(censusOf(whole, contract)), THE_ACCUSED, 'a view that holds the bond');
  assert.deepEqual(outcome(censusOf({ blocks: whole.blocks.slice(15), firstHeight: 15 }, contract)), NOBODY);
});
