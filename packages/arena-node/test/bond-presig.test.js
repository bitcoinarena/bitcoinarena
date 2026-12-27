// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A BOND'S slash_presig AT BONDING (spec 5A.3B, RULED 2026-11-02, kanban #1053): an advertisement update carries it, to a hold output with no release leaf, and a template-3 bond counts only with
// it census_confirmations deep. A reader, the page included, checks one signature over the bond, its advertisement and its census key: no panels, no draw, no census.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { deriveCensus } from '../../arena-protocol/src/census.js';
import { censusFromEvidence, entryFromEvidence } from '../../arena-protocol/src/client-committee.js';
import { advertId, decodeAdvert, encodeAdvert, SLASH_PRESIG_BYTES } from '../../arena-protocol/src/advert.js';
import { bond3OutputKey, bondInternalKey, bondOutputKey, holdOutputKey, slashStartLeaf } from '../../arena-protocol/src/bond-script.js';
import { arbitrationCommitment } from '../../arena-protocol/src/arbitration-tx.js';
import { serializeSpend } from '../../arena-protocol/src/bond-spend.js';
import { fraudProofHash } from '../../arena-protocol/src/slash.js';
import { bondPresigDigest, bondPresigStands, holdClocksOf, roundPresigPlan, signSlashPresig } from '../../arena-protocol/src/slash-presig.js';
import { genesisFor } from '../../arena-protocol/src/genesis.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { BOND_SUM_VERSION } from '../../arena-protocol/src/constants.js';
import { taggedHash, toHex } from '../../arena-protocol/src/hash.js';
import { bondTransaction, advertUpdateTransaction } from '../../arena-protocol/tools/bond.js';
import { chainOf } from '../../arena-protocol/tools/chainview.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { censusEvidenceOf } from '../src/roster.js';
import { tweakPoint, combine, bondSetFor } from '../src/curve.js';
import { createSlashRelease } from '../src/slash-release-run.js';
import { startedIn } from '../src/slash-starts.js';

const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const secretOf = (n) => taggedHash('ARENA/test/BondPresig', Uint8Array.from([n]));
const g = genesisFor('regtest');
const FIRST = 1000, BONDED = 1005, CENSUS = 1040, censusKey = schnorr.getPublicKey(secretOf(99));
const contract = { bondMinSats: 50000n, protocolVersion: BOND_SUM_VERSION, networkId: NETWORK_ID_REGTEST, censusHeight: CENSUS, censusConfirmations: 6 };
const bondSet = () => ({ ...bondSetFor('regtest'), standingKeys: [{ epoch: 0, publicKey: censusKey, height: 0 }] });

const advertOf = (n) => ({ nodePubkey: schnorr.getPublicKey(secretOf(n)), operatorId: `op${n}`, protocolVersions: [BOND_SUM_VERSION], hostedGames: [NEXTBLOCK_GAME_ID], roles: ['game', 'settlement'], endpoint: `ws://node${n}`,
  region: 'eu-west', capacityClass: 1, softwareHash: new Uint8Array(32).fill(2), settlementCapabilities: 0, lightningCapabilities: 0, bondTxid: new Uint8Array(32), bondVout: 0, bondScriptTemplateVersion: 3,
  bondMaturityHeight: BONDED + 200, censusKey, ownerPubkey: schnorr.getPublicKey(secretOf(n)), payoutPubkey: new Uint8Array(32).fill(3), guardianOf: [], timestamp: 1788700000000n });

function bondOf(n, previous = 0x31) {
  const advert = advertOf(n), node = advert.nodePubkey;
  const inner = bondInternalKey({ nodeKey: node, arbitrationKeys: g.arbitrationKeys }, { combine }).internalKey;
  const { outputKey } = bond3OutputKey({ nodeKey: node, ownerKey: node, censusKey, bondMaturity: advert.bondMaturityHeight }, { tweakPoint });
  const raw = bondTransaction(advert, { outputKey, previousTxid: new Uint8Array(32).fill(previous + n) });
  const tx = parseTransaction(raw), o = tx.outputs[0];
  return { n, advert, raw, txid: tx.txid, bond: { txid: tx.txid, vout: 0, value: o.value, script: o.script } };
}
const presigOf = (b, secret = secretOf(b.n)) => signSlashPresig(bondPresigDigest({ bond: b.bond, advert: b.advert, networkId: NETWORK_ID_REGTEST, tweakPoint }).digest, (d) => schnorr.sign(d, secret));
const update = (b, advert, previous = 0x70) => advertUpdateTransaction(advert, { bondTxid: b.txid, bondVout: 0, signature: schnorr.sign(advertId(advert), secretOf(b.n)), previousTxid: new Uint8Array(32).fill(previous) });
const presigUpdate = (b, presig = presigOf(b), previous = 0x70) => update(b, { ...b.advert, slashPresig: presig, timestamp: 1788700000001n }, previous);

/** A chain holding `at`: height -> raw transactions. */
const chain = (at) => chainOf(Array.from({ length: CENSUS + 10 - FIRST }, (_, i) => ({ transactions: at[FIRST + i] || [] })), FIRST);
const censusOf = (view, c = contract) => {
  const byTxid = new Map();
  for (const b of view.blocks) for (const raw of b.transactions) byTxid.set(toHex(parseTransaction(raw).txid), raw);
  const r = deriveCensus(view, { contract: c, bond: bondSet(), verifyUpdate: verify, resolve: (e) => { const raw = byTxid.get(toHex(e.txid)); return raw ? { transaction: raw } : null; } });
  assert.equal(r.ok, true, r.why);
  return r;
};

test('the field: 65 bytes after a marker, only when written, every advertisement before it keeps its bytes, and it reads back beside the others', () => {
  const plain = advertOf(1), bytes = encodeAdvert(plain);
  assert.deepEqual(encodeAdvert({ ...plain, slashPresig: undefined }), bytes);
  const presig = new Uint8Array(SLASH_PRESIG_BYTES).fill(7);
  assert.equal(encodeAdvert({ ...plain, slashPresig: presig }).length, bytes.length + 66);
  // a template-3 advert's emergency key is its owner key (kanban #1093 part 1, ruling #1103): the same 32 bytes when named
  for (const more of [{}, { serving: false }, { emergencyPubkey: plain.ownerPubkey }, { declares: { bondMinSats: 1n, proposalDepositSats: 2n } },
    { declares: { bondMinSats: 1n, proposalDepositSats: 2n }, emergencyPubkey: plain.ownerPubkey, serving: false }]) {
    const back = decodeAdvert(encodeAdvert({ ...plain, ...more, slashPresig: presig }));
    assert.deepEqual(back.slashPresig, presig);
    if (more.serving === false) assert.equal(back.serving, false);
    if (more.emergencyPubkey) assert.deepEqual(back.emergencyPubkey, more.emergencyPubkey);
    if (more.declares) assert.equal(back.declares.proposalDepositSats, 2n);
    const without = decodeAdvert(encodeAdvert({ ...plain, ...more }));
    assert.equal(without.slashPresig, undefined);
  }
  assert.throws(() => encodeAdvert({ ...plain, slashPresig: new Uint8Array(64) }), /65 bytes/);
});

test('the hold has no release leaf, its script takes no census and no panels, and one signature check reads it', () => {
  const b = bondOf(1), built = bondPresigDigest({ bond: b.bond, advert: b.advert, networkId: NETWORK_ID_REGTEST, tweakPoint });
  assert.equal(built.ok, true, built.why);
  assert.equal(built.hold.leaves.release, undefined);
  assert.ok(built.hold.leaves.return && built.hold.leaves.fallback);
  const stands = (presig, over = {}) => bondPresigStands({ presig, bond: b.bond, advert: b.advert, networkId: NETWORK_ID_REGTEST, tweakPoint, verify, ...over });
  assert.equal(stands(presigOf(b)), true);
  assert.equal(stands(presigOf(b, secretOf(7))), false, 'another key');
  assert.equal(stands(presigOf(b), { bond: { ...b.bond, value: b.bond.value + 1n } }), false, 'another amount');
  assert.equal(stands(presigOf(b), { advert: { ...b.advert, bondMaturityHeight: b.advert.bondMaturityHeight + 1 } }), false, 'another maturity');
  assert.equal(stands(presigOf(b), { advert: { ...b.advert, censusKey: schnorr.getPublicKey(secretOf(98)) } }), false, 'another census key');
});

test('a template-3 bond counts only with its presig census_confirmations deep, and is named until then', () => {
  const b = bondOf(1);
  const none = censusOf(chain({ [BONDED]: [b.raw] }));
  assert.deepEqual([none.entries.length, none.excluded.length, none.excluded[0].step], [0, 1, 'presig']);
  assert.match(none.excluded[0].why, /no slash_presig 6 block\(s\) deep/);
  const atDepth = censusOf(chain({ [BONDED]: [b.raw], [CENSUS - 5]: [presigUpdate(b)] }));
  assert.equal(atDepth.entries.length, 1, JSON.stringify(atDepth.excluded.map((x) => x.why)));
  assert.equal(atDepth.entries[0].presigBy.height, CENSUS - 5);
  const short = censusOf(chain({ [BONDED]: [b.raw], [CENSUS - 4]: [presigUpdate(b)] }));
  assert.equal(short.entries.length, 0, 'one block short');
  const above = censusOf(chain({ [BONDED]: [b.raw], [CENSUS + 1]: [presigUpdate(b)] }));
  assert.equal(above.entries.length, 0, 'above the census height is not in this census');
});

test('a presig that does not verify counts for nothing, and neither does one for another bond', () => {
  const a = bondOf(1), other = bondOf(2);
  const bent = presigOf(a).slice(); bent[3] ^= 1;
  assert.equal(censusOf(chain({ [BONDED]: [a.raw], [BONDED + 1]: [presigUpdate(a, bent)] })).entries.length, 0);
  assert.equal(censusOf(chain({ [BONDED]: [a.raw, other.raw], [BONDED + 1]: [presigUpdate(a, presigOf(other))] })).entries.length, 0);
});

test('a later update leaves it standing, and the newest advertisement still decides what the node says', () => {
  const b = bondOf(1);
  const later = { ...b.advert, endpoint: 'ws://elsewhere', timestamp: 1788700000002n };
  const got = censusOf(chain({ [BONDED]: [b.raw], [BONDED + 1]: [presigUpdate(b)], [BONDED + 2]: [update(b, later, 0x71)] }));
  assert.equal(got.entries.length, 1);
  assert.equal(got.entries[0].advert.endpoint, 'ws://elsewhere');
  assert.equal(got.entries[0].presigBy.height, BONDED + 1);
});

test('a page checks what a seat counts: the evidence carries the update, and a seat that keeps it back has handed a bond nobody counts', () => {
  const bonds = [bondOf(1), bondOf(2)];
  const view = chain({ [BONDED]: bonds.map((b) => b.raw), [BONDED + 1]: bonds.map((b, i) => presigUpdate(b, presigOf(b), 0x70 + i)) });
  const census = censusOf(view);
  assert.equal(census.entries.length, 2);
  const ev = censusEvidenceOf(census, view);
  assert.equal(ev.ok, true, ev.why);
  assert.ok(ev.entries.every((x) => x.presig && x.presig.transaction));
  const reader = { contract: { ...contract, censusRoot: census.root }, headers: view.blocks.map((b) => b.header), firstHeight: FIRST, bond: bondSet(), verify };
  const read = censusFromEvidence(ev.entries, reader);
  assert.equal(read.ok, true, read.why);
  assert.equal(toHex(read.root), toHex(census.root), 'the same root as the seat');
  const kept = entryFromEvidence({ ...ev.entries[0], presig: undefined }, reader);
  assert.equal(kept.ok, false);
  assert.match(kept.why, /none was handed/);
  const shallow = entryFromEvidence(ev.entries[0], { ...reader, contract: { ...contract, censusHeight: BONDED + 2 } });
  assert.equal(shallow.ok, false);
  assert.match(shallow.why, /not between the bond and census_confirmations/);
  const swapped = entryFromEvidence({ ...ev.entries[0], presig: ev.entries[1].presig }, reader);
  assert.equal(swapped.ok, false);
  assert.match(swapped.why, /not in an update of this bond/);
});

// ---- EACH BOND KEEPS ITS OWN OWNER KEY, WHATEVER ITS NODE'S NEWEST ADVERTISEMENT NAMES (kanban #6134, #7429) ----
const STARTED = BONDED + 10, NEWER = 1788700000005n, otherOwner = schnorr.getPublicKey(secretOf(78)), PROOF = Uint8Array.of(7, 7, 1), clocks = holdClocksOf(NETWORK_ID_REGTEST);
const ownHold = (b) => holdOutputKey({ ownerKey: b.advert.ownerPubkey, censusKey, bondMaturity: b.advert.bondMaturityHeight, panelA: [], panelB: [], ...clocks }, { tweakPoint });
/** The slash start of a bond: input 0 the bond by its start leaf, output 0 the whole bond in its hold with no panels, then the commitment to the proof; a fee coin of 700 on input 1. */
const startOf = (b) => serializeSpend({ version: 2, locktime: 0, inputs: [{ txid: b.txid, vout: 0, sequence: 0xfffffffd }, { txid: new Uint8Array(32).fill(0x5f), vout: 0, sequence: 0xfffffffd }],
  outputs: [{ value: b.bond.value, script: ownHold(b).script }, arbitrationCommitment(fraudProofHash(PROOF), STARTED - 1, new TextEncoder().encode('arena'))],
  witnesses: [[new Uint8Array(64), new Uint8Array(65), slashStartLeaf(b.advert.nodePubkey, censusKey), new Uint8Array(65)], [new Uint8Array(64)]] });
/** A second bond of that node, of template 2, signed by it and newer than all it said before: its body decides for every bond of the node, and names no owner key. */
function secondBondOf(b, more = {}) {
  const advert = { ...b.advert, bondScriptTemplateVersion: 2, bondMaturityHeight: STARTED + 201, timestamp: NEWER, ...more };
  delete advert.censusKey; delete advert.ownerPubkey;
  const node = advert.nodePubkey, internalKey = bondInternalKey({ nodeKey: node, arbitrationKeys: g.arbitrationKeys }, { combine }).internalKey;
  const { outputKey } = bondOutputKey({ nodeKey: node, arbitrationKeys: g.arbitrationKeys, arbitrationK: g.arbitrationK, bondMaturity: advert.bondMaturityHeight, internalKey }, { tweakPoint, combine });
  return bondTransaction(advert, { outputKey, value: 60000, signature: schnorr.sign(advertId(advert), secretOf(b.n)), previousTxid: new Uint8Array(32).fill(0x61) });
}
/** The census of a chain with that bond, its presig, and `later`: height -> raw transactions. */
const censusWith = (b, later) => censusOf(chain({ [BONDED]: [b.raw], [BONDED + 1]: [presigUpdate(b)], ...later }));
/** What a holder of the census key answers when asked to sign that start's fallback, over that census, after a pass of its own: the pass reads the start and rebuilds its hold (holdOf), and the door answers from what the pass left (kanban #7530). */
async function fallbackAsked(census, b) {
  const seat = secretOf(120), raw = startOf(b), start = toHex([...parseTransaction(raw).txid].reverse());
  const run = createSlashRelease({ key: schnorr.getPublicKey(seat), secret: seat, networkId: NETWORK_ID_REGTEST, clocks, db: new DatabaseSync(':memory:'), tweakPoint, tipHeight: async () => CENSUS,
    entriesAtTip: async () => census.entries, startedAtTip: async () => startedIn(census), rawTx: async (txid) => (txid === start ? raw : null),
    prevoutsOf: async () => [null, { value: 700n, script: Uint8Array.from([0x51, 0x20, ...new Uint8Array(32).fill(0x73)]) }], txOut: async () => null, unspent: async () => true, spenderOf: async () => null,
    fetchProof: async () => PROOF, judge: Object.assign(async () => ({ verdict: false, why: 'not judged in this test' }), { read: () => ({ ok: true, kind: 'theft' }) }), panelsOf: () => ({ ok: false }),
    lossesFor: async () => ({ ok: false }), send: async () => { throw new Error('nothing is sent here'); }, urlOf: (k) => `http://seat-${k}`, fetchFn: async () => ({ ok: false, status: 404, json: async () => ({}), text: async () => '' }) });
  await run.pass();
  return run.checkFallback({ start, proof: toHex(PROOF), tableId: '00'.repeat(32) });
}
const REBUILT = /^this seat's own pass has built no table for that start: ask again after its next pass$/;   // what a seat says after it rebuilt the hold; before, "...: that start pays no hold this seat can rebuild: ..."


test('(a) a node that posts a second bond of template 2 with serving = false after its start: the started bond keeps its own owner key, and its hold is rebuilt', async () => {
  const b = bondOf(1), census = censusWith(b, { [STARTED]: [startOf(b)], [STARTED + 1]: [secondBondOf(b, { serving: false })] });
  const started = startedIn(census);
  assert.deepEqual([census.entries.length, started.length, started[0] && started[0].hold.height], [0, 1, STARTED], 'the node is out of the census, and its started bond is among what the census left out');
  assert.deepEqual([started[0].advert.serving, started[0].advert.bondScriptTemplateVersion, toHex(started[0].advert.ownerPubkey)], [false, 3, toHex(b.advert.ownerPubkey)], 'the newest body decides what the node says; the lock is the bond\'s own');
  assert.match((await fallbackAsked(census, b)).why, REBUILT);
});

test('(b) a node that names another owner key in an update after its start, serving = true: the started bond keeps its own owner key, and its hold is rebuilt', async () => {
  const b = bondOf(1), census = censusWith(b, { [STARTED]: [startOf(b)], [STARTED + 1]: [update(b, { ...b.advert, ownerPubkey: otherOwner, endpoint: 'ws://elsewhere', timestamp: NEWER }, 0x72)] });
  assert.deepEqual([census.entries.length, census.entries[0].advert.endpoint, census.entries[0].hold.height], [1, 'ws://elsewhere', STARTED], 'the update is read, and the node stays in the census with its started bond');
  assert.equal(toHex(census.entries[0].advert.ownerPubkey), toHex(b.advert.ownerPubkey), 'not the key the update names');
  assert.match((await fallbackAsked(census, b)).why, REBUILT);
  const named = censusWith(b, { [STARTED]: [startOf(b)] });
  assert.deepEqual([toHex(census.root), census.entries.map((e) => toHex(e.txid))], [toHex(named.root), named.entries.map((e) => toHex(e.txid))], 'and the census is the one without that update: root, entries and order');
});

test('(c) a template-3 node whose newest advertisement is a template-2 body: its template-3 bond keeps its owner key, and the round\'s presig plan stands', () => {
  const b = bondOf(1), census = censusWith(b, { [STARTED + 1]: [secondBondOf(b)] }), mine = census.entries.find((e) => toHex(e.txid) === toHex(b.txid));
  assert.deepEqual([census.entries.length, mine.advert.bondScriptTemplateVersion, mine.advert.timestamp, toHex(mine.advert.ownerPubkey)], [2, 3, NEWER, toHex(b.advert.ownerPubkey)]);
  const panel = (from) => Array.from({ length: 5 }, (_, i) => ({ pubkey: schnorr.getPublicKey(secretOf(from + i)) })), panels = { ok: true, panelA: panel(130), panelB: panel(140) };
  const planned = roundPresigPlan({ entries: census.entries, contract, panels, tweakPoint });
  assert.equal(planned.ok, true, planned.why);
  const [asked] = planned.plan.get(toHex(b.advert.nodePubkey));
  const own = holdOutputKey({ ownerKey: b.advert.ownerPubkey, censusKey, bondMaturity: b.advert.bondMaturityHeight, panelA: panels.panelA.map((p) => p.pubkey), panelB: panels.panelB.map((p) => p.pubkey), ...clocks }, { tweakPoint });
  assert.deepEqual([planned.plan.size, asked.txid, toHex(asked.hold.script)], [1, toHex(b.txid), toHex(own.script)], 'one bond to presign, into the hold of its own owner key');
});

test('a page reads the same: an update that names another owner key, and a newer template-2 body, leave a template-3 bond its own owner key in the census a client checks', () => {
  const b = bondOf(1);
  for (const [name, later] of [['update', { [STARTED + 1]: [update(b, { ...b.advert, ownerPubkey: otherOwner, timestamp: NEWER }, 0x72)] }], ['template 2', { [STARTED + 1]: [secondBondOf(b)] }]]) {
    const view = chain({ [BONDED]: [b.raw], [BONDED + 1]: [presigUpdate(b)], ...later }), census = censusOf(view), ev = censusEvidenceOf(census, view);
    assert.equal(ev.ok, true, `${name}: ${ev.why}`);
    const read = censusFromEvidence(ev.entries, { contract: { ...contract, censusRoot: census.root }, headers: view.blocks.map((x) => x.header), firstHeight: FIRST, bond: bondSet(), verify });
    assert.equal(read.ok, true, `${name}: ${read.why}`);
    const mine = read.entries.find((e) => toHex(e.txid) === toHex(b.txid));
    assert.deepEqual([toHex(read.root), toHex(mine.advert.ownerPubkey)], [toHex(census.root), toHex(b.advert.ownerPubkey)], name);
  }
});
