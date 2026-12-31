// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE FALLBACK'S FROST GATHERING (spec 5A.3B, kanban #972, decision #1083): the census key's holders, each with its own store, its own run and its own signer, ask each
// other at their doors (POST /census-sign/commit kind fallback, then /census-sign/share). A real key, dealt as a polynomial of degree 3 (threshold 4, shares x 1..8), real
// FROST shares and a real BIP-340 sighash of the hold's fallback leaf: what comes out is either one signature of the key over the bytes every holder built, or nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import { holdOutputKey, slashStartLeaf } from '../../arena-protocol/src/bond-script.js';
import { arbitrationCommitment, arbitrationCommitmentIn, holdSlashSpend } from '../../arena-protocol/src/arbitration-tx.js';
import { serializeSpend } from '../../arena-protocol/src/bond-spend.js';
import { decodeSlashPayoutTable, encodeSlashPayoutTable, slashPayoutTableId } from '../../arena-protocol/src/slash.js';
import { holdSpendDigest } from '../../arena-protocol/src/slash-release.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { CARRIER_PAYOUT_MARGIN_MSAT } from '../../arena-protocol/src/genesis.js';
import { taggedHash, toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { tweakPoint } from '../src/curve.js';
import { createCensusSigner, askId } from '../src/census-sign.js';
import { censusKeyWork } from '../src/census-key-work.js';
import { gathersOf, handedOver } from './census-sign-gathered.js';
const { createSlashRelease } = await import('../src/slash-release-run.js');   // after the spy above

const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const toScalar = (b) => BigInt(`0x${toHex(b)}`) % N;
const tag = (n) => taggedHash('ARENA/test/FallbackRun', Uint8Array.of(n));
// THE CENSUS KEY: a polynomial of degree 3 under an even key, so 4 shares sign
const THRESHOLD = 4;
const dealt = (() => {
  let a0 = toScalar(tag(1));
  if (secp256k1.getPublicKey(tag(1), true)[0] === 3) a0 = N - a0;
  const co = [a0, toScalar(tag(2)), toScalar(tag(3)), toScalar(tag(4))];
  return { publicKey: schnorr.getPublicKey(tag(1)), share: (x) => co.reduce((sum, c, i) => (sum + c * BigInt(x) ** BigInt(i)) % N, 0n) };
})();
const census = { key: dealt.publicKey, hex: toHex(dealt.publicKey) };
const person = (n) => { const secret = tag(100 + n); return { secret, key: schnorr.getPublicKey(secret), hex: toHex(schnorr.getPublicKey(secret)) }; };
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const b32 = (n) => new Uint8Array(32).fill(n);

const clocks = { holdBlocks: 1, returnBlocks: 36, fallbackBlocks: 24 };
const A = [1, 2, 3, 4].map(person), B = [5, 6, 7, 8].map(person);
const panels = { panelA: A.map((p) => p.key), panelB: B.map((p) => p.key) };
// THE HOLDERS: the accused and a seat of the round hold the most shares, so a carrier list that did not leave them out would start with them
const accused = person(40), seat = person(41);
const others = [person(50), person(51), person(52), person(53)];
const LAYOUT = [[accused, [1, 2]], [seat, [3, 4]], [others[0], [5]], [others[1], [6]], [others[2], [7]], [others[3], [8]]];
const BOND = 1_000_000n, MATURITY = 600, START_HEIGHT = 400, SLASH_HEIGHT = 399;
const hold = holdOutputKey({ ownerKey: accused.key, censusKey: census.key, ...panels, bondMaturity: MATURITY, ...clocks }, { tweakPoint });
const proofBytes = Uint8Array.from([7, 7, 7]);
const proofId = taggedHash('ARENA/v1/SlashProof', proofBytes);
const roundId = b32(0x52);
const bond = { txid: b32(0x81), vout: 1 };
const feeCoin = { txid: b32(0x82), vout: 0, value: 700n, script: fromHex(`5120${'83'.repeat(32)}`) };
const startTx = { version: 2, locktime: 0, inputs: [{ txid: bond.txid, vout: bond.vout, sequence: 0xfffffffd }, { txid: feeCoin.txid, vout: 0, sequence: 0xfffffffd }],
  outputs: [{ value: BOND, script: hold.script }, arbitrationCommitment(proofId, SLASH_HEIGHT, new TextEncoder().encode('arena'))] };
const startRaw = serializeSpend({ ...startTx, witnesses: [[new Uint8Array(64), new Uint8Array(65), slashStartLeaf(accused.key, census.key), new Uint8Array(65)], [new Uint8Array(64), new Uint8Array(34), new Uint8Array(33)]] });
const startTxid = parseTransaction(startRaw).txid;
const startHex = toHex([...startTxid].reverse());
const feeFunding = serializeSpend({ version: 2, locktime: 0, inputs: [{ txid: b32(9), vout: 0, sequence: 0 }], outputs: [{ value: 700n, script: feeCoin.script }], witnesses: [[new Uint8Array(64)]] });
// A SECOND BOND, slashed one block later by a proof of its own (kanban #7530): another seat's, under the same census key and panels
const accused2 = person(42), proof2 = Uint8Array.from([8, 8, 8]), proof2Id = taggedHash('ARENA/v1/SlashProof', proof2);
const hold2 = holdOutputKey({ ownerKey: accused2.key, censusKey: census.key, ...panels, bondMaturity: MATURITY, ...clocks }, { tweakPoint });
const start2Raw = serializeSpend({ ...startTx, inputs: [{ txid: b32(0x91), vout: 0, sequence: 0xfffffffd }, startTx.inputs[1]], outputs: [{ value: BOND, script: hold2.script }, arbitrationCommitment(proof2Id, SLASH_HEIGHT, new TextEncoder().encode('arena'))],
  witnesses: [[new Uint8Array(64), new Uint8Array(65), slashStartLeaf(accused2.key, census.key), new Uint8Array(65)], [new Uint8Array(64), new Uint8Array(34), new Uint8Array(33)]] });
const start2Txid = parseTransaction(start2Raw).txid, start2Hex = toHex([...start2Txid].reverse());

const player = person(60);
const fedA = 'fa'.repeat(32), fedB = 'fb'.repeat(32);
const reserveKey = (fid) => Uint8Array.from([0x02, ...fromHex(fid)]);
const federations = [{ federation: fedA, status: 'OPEN', reserveKey: toHex(reserveKey(fedA)), reserveSats: '100000', exposureCapSats: '1000000' },
  { federation: fedB, status: 'OPEN', reserveKey: toHex(reserveKey(fedB)), reserveSats: '500000', exposureCapSats: '1000000' }];
const contract = { federationId: fromHex(fedA), slashRemainder: 'SPLIT', minScore: 1, censusHeight: 300 };
const LOSS = 300_000_000n;
const advert = { bondScriptTemplateVersion: 3, censusKey: census.key, ownerPubkey: accused.key, bondMaturityHeight: MATURITY };
const entry2 = { pubkey: accused2.key, txid: b32(0x91), vout: 0, bondSats: String(BOND), script: fromHex(`5120${'85'.repeat(32)}`), hold: { txid: toHex(start2Txid), vout: 0, height: START_HEIGHT + 1 }, advert: { ...advert, ownerPubkey: accused2.key } };
const entries = [{ pubkey: accused.key, txid: bond.txid, vout: bond.vout, bondSats: String(BOND), script: fromHex(`5120${'84'.repeat(32)}`), hold: { txid: toHex(startTxid), vout: 0, height: START_HEIGHT }, advert },
  ...[seat, ...others, ...A, ...B].map((p, i) => ({ pubkey: p.key, txid: b32(10 + i), vout: 0, bondSats: String(BOND), advert }))];

/**
 * The holders of `LAYOUT`, each a seat of its own: its run (createSlashRelease) and its census signer, which hands a `kind: fallback` ask to that run's checkFallback, as
 * slash-start-run.js does. `down` answers nothing at its door; `unread` cannot read the losses; `deviant` reads the player's loss otherwise, so it builds another table (the loads no longer would: a fallback
 * opens past the reserve key's cap, so its reserves' part is all in the escrow, kanban #1130). A holder signs the table its own pass built (kanban #7530): `built()` is one pass of
 * every holder that is up, during which no holder is asked for its signature. `blind` cannot judge the proof now, so its pass does not come to the bond.
 * `tip` may be a function; `layout` other holders than LAYOUT's. `second`: the second bond is started too, `{ roundId, held }` where its proof names another round or is judged as another offence; `lossesOf(holder hex)` is the loss reader.
 */
function world({ down = [], deviant = [], unread = [], blind = [], tip = START_HEIGHT + clocks.fallbackBlocks - 1, refusal = 'txn-already-in-mempool', txOut = undefined, held = new Map(), generationAt = undefined, second = null, lossesOf = null, layout = LAYOUT, asker = null, asks = [] } = {}) {
  const is2 = (bytes) => toHex(bytes) === toHex(proof2);
  const urlOf = (k) => `http://seat-${k}`;
  const seats = new Map(), sent = [], dbs = new Map();
  let building = false;
  const holders = layout.map(([p, xs]) => ({ key: p.hex, shares: xs.length, ...(generationAt && { ids: xs }) }));
  const answer = (body, status = 200) => ({ ok: status === 200, status, json: async () => body, text: async () => JSON.stringify(body) });
  const fetchFn = async (url, init = {}) => {
    const u = new URL(url), k = u.host.slice(5);
    if (down.includes(k)) throw new Error('connect ECONNREFUSED');
    const s = seats.get(k);
    if (!s) return answer({ why: 'no such seat' }, 404);
    if (u.pathname === '/census-sign/commit' && building) throw new Error('connect ECONNREFUSED');
    if (u.pathname === '/census-sign/commit') { const ask = JSON.parse(init.body); asks.push(ask); return answer(await s.signer.takeCommit(ask)); }
    if (u.pathname === '/census-sign/share') return answer(await s.signer.takeShare(JSON.parse(init.body)));
    if (u.pathname === '/slash-release') return answer(s.run.served(u.searchParams.get('start')));
    if (u.pathname === '/slash-pegin') { try { return answer(await s.run.ownPegIn(u.searchParams.get('start'), u.searchParams.get('federation'), u.searchParams.get('use') || 'players')); } catch (e) { return answer({ why: e.message }, 409); } }
    return answer({}, 404);
  };
  // `held`: the transactions every holder's own node holds beside the start's, in its mempool or in a block (display txid -> bytes)
  const rawTx = async (txid) => (txid === startHex ? startRaw : second && txid === start2Hex ? start2Raw : txid === toHex([...feeCoin.txid].reverse()) ? feeFunding : held.get(txid) ?? null);
  // ONE CHAIN: the first send of a txid is taken and every node holds it from then on; any later one is refused as bitcoind refuses it
  const send = (by) => async (hex) => {
    const txid = toHex([...parseTransaction(fromHex(hex)).txid].reverse());
    if (held.has(txid)) throw new Error(refusal);
    sent.push({ by, hex, txid });
    held.set(txid, fromHex(hex));
    return txid;
  };
  for (const [p, xs] of layout) {
    const shares = { shares: new Map(xs.map((x) => [x, dealt.share(x)])) };
    const db = new DatabaseSync(':memory:');
    dbs.set(p.hex, db);
    let made = 0;
    const port = { peginAddress: async () => `addr-${p.hex}-${made++}` };
    const s = {};
    s.run = createSlashRelease({ asker: asker && asker(p), key: p.key, secret: p.secret, networkId: NETWORK_ID_REGTEST, clocks, db, tweakPoint, tipHeight: async () => (typeof tip === 'function' ? tip() : tip), entriesAtTip: async () => (second ? [...entries, entry2] : entries), rawTx,
      unspent: async () => true, txOut, fetchProof: async (id) => (toHex(id) === toHex(proof2Id) ? proof2 : proofBytes),
      judge: Object.assign(async (bytes) => (blind.includes(p.hex) ? { verdict: null, why: 'not yet' } : { verdict: true, held: (is2(bytes) && second.held) || { offence: 'X' } }), { read: (bytes) => ({ ok: true, roundId: (is2(bytes) && second.roundId) || roundId, contract }) }),
      panelsOf: () => ({ ok: true, ...panels }), seatsOf: async () => [seat.hex],
      lossesFor: async () => (lossesOf ? lossesOf(p.hex) : unread.includes(p.hex) ? { ok: false, why: 'no seat answers' } : { ok: true, losses: new Map([[player.hex, deviant.includes(p.hex) ? LOSS - 1000n : LOSS]]), entryIds: new Map([[player.hex, b32(0x31)]]) }),
      federations: async () => (deviant.includes(p.hex) ? federations.map((f) => ({ ...f, reserveSats: '0' })) : federations), portFor: async () => port,
      scriptOf: (address) => fromHex(`5120${toHex(taggedHash('ARENA/test/Address', new TextEncoder().encode(address)))}`), reserveKeyOf: async (fid) => reserveKey(fid), urlOf,
      heldKey: (k) => (toHex(k) === census.hex ? shares : null), thresholdOf: (k) => (k === census.hex ? THRESHOLD : null), holdersOf: async (k) => (k === census.hex ? holders : []), generationAt,
      signer: () => s.signer, send: send(p.hex), stepMs: 0, fetchFn });
    s.signer = createCensusSigner({ key: p.key, work: censusKeyWork, held: (k) => (toHex(k) === census.hex ? shares : null), rosterOf: () => ({ total: 8, threshold: THRESHOLD }),
      check: (request) => (request && request.kind === 'fallback' ? s.run.checkFallback(request) : { ok: false, why: 'this test signs only fallbacks' }) });
    seats.set(p.hex, s);
  }
  const passOf = async (p) => (await seats.get(p.hex).run.pass()).find((x) => x.path === 'fallback');
  const built = async () => { building = true; try { for (const [p] of layout) if (!down.includes(p.hex)) await passOf(p); } finally { building = false; } };
  return { seats, sent, dbs, passOf, built };
}

/** The fallback a holder sent, checked as Bitcoin checks it: one signature of the census key on the fallback leaf's sighash, the start's output 0 its only input. */
function checkSent(raw) {
  const tx = parseTransaction(fromHex(raw));
  assert.equal(tx.inputs.length, 1);
  assert.equal(toHex(tx.inputs[0].previousTxid), toHex(startTxid));
  assert.equal(tx.inputs[0].previousVout, 0);
  assert.equal(tx.inputs[0].sequence, clocks.fallbackBlocks, 'it waits slash_fallback_blocks');
  const [sig, leaf, control] = tx.witnesses[0];
  assert.equal(tx.witnesses[0].length, 3, 'one signature, the leaf, its control block');
  assert.equal(toHex(leaf), toHex(hold.scripts.fallback));
  const digest = holdSpendDigest({ spend: { tx: { version: tx.version, locktime: tx.locktime, inputs: [{ txid: startTxid, vout: 0, sequence: clocks.fallbackBlocks }], outputs: tx.outputs }, prevouts: [{ value: BOND, script: hold.script }] }, hold, path: 'fallback' });
  assert.ok(verify(sig, digest, census.key), 'a BIP-340 signature of the census key over the fallback\'s own sighash');
  assert.equal(control.length, 33 + 32 * (hold.leaves.release ? 2 : 1));
  return tx;
}

test('every holder answers: one fallback goes out, signed by the key over the table every holder built, and neither the accused nor a seat of the round carries', async () => {
  const w = world();
  // NO HOLDER HAS BUILT YET: asked, each refuses, and says until when
  const alone = await w.passOf(others[0]);
  assert.equal(alone.why, `1 of the ${THRESHOLD} shares of that key answered`);
  assert.ok(alone.refused.every((x) => x.why === 'this seat\'s own pass has built no table for that start: ask again after its next pass'), alone.refused.map((x) => x.why).join('; '));
  assert.equal(w.sent.length, 0);
  await w.built();
  const first = await w.passOf(others[0]);
  assert.ok(first && first.ok, first && first.why);
  assert.ok(first.shares >= THRESHOLD);
  assert.equal(w.sent.length, 1);
  const tx = checkSent(w.sent[0].hex);
  // THE REST FILE TOO, IN THIS TEST'S TURN OF 0 MS: the same txid, refused by the chain as known, and taken as sent
  for (const p of [accused, seat, ...others.slice(1)]) { const r = await w.passOf(p); assert.ok(r.ok, r.why); assert.equal(r.txid, first.txid); }
  assert.equal(w.sent.length, 1, 'one transaction on the chain');
  const tables = LAYOUT.map(([p]) => w.seats.get(p.hex).run.served(startHex).fallback.table);
  assert.equal(new Set(tables).size, 1, 'every holder\'s table is byte-equal');
  const t = decodeSlashPayoutTable(fromHex(tables[0]));
  assert.equal(toHex(arbitrationCommitmentIn([tx.outputs[0]]).hint), toHex(slashPayoutTableId(t)), 'its OP_RETURN names that table');
  assert.equal(toHex(arbitrationCommitmentIn([tx.outputs[0]]).proofId), toHex(proofId));
  assert.deepEqual(tx.outputs.slice(1).map((o) => [o.value, toHex(o.script)]), t.outputs.map((o) => [o.value, toHex(o.script)]), 'it pays its table, in order');
  // THE CARRIERS: the holders less the accused and the round's seats. Those two were never asked for a peg-in, and no output pays a script of theirs
  for (const p of [accused, seat]) assert.equal(w.dbs.get(p.hex).prepare('SELECT COUNT(*) AS n FROM slash_pegins').get().n, 0, `${p === accused ? 'the accused' : 'the seat'} made no peg-in`);
  const pegScripts = new Map(others.map((p) => [p.hex, w.dbs.get(p.hex).prepare('SELECT script FROM slash_pegins WHERE start = ?').all(startHex).map((r) => toHex(new Uint8Array(r.script)))]));
  const carried = t.outputs.filter((o) => o.pays === 'player_carrier' || o.pays === 'reserves');
  assert.ok(carried.length >= 1);
  for (const o of carried) assert.ok([...pegScripts.values()].some((list) => list.includes(toHex(o.script))), 'each carried output pays a peg-in of a holder that is no seat of the round');
  // THE PLAYERS' PART GOES TO THE FIRST OF THEM: equal shares, so by key
  const firstCarrier = [...others].sort((a, b) => (a.hex < b.hex ? -1 : 1))[0];
  const players = t.outputs.find((o) => o.pays === 'player_carrier');
  assert.equal(toHex(players.script), (await w.seats.get(firstCarrier.hex).run.ownPegIn(startHex, fedA, 'players')).script);
  assert.equal(players.value * 1000n, LOSS + CARRIER_PAYOUT_MARGIN_MSAT.regtest, 'the loss plus the carrier margin the fallback\'s table names too (kanban #1086)');
  assert.deepEqual([t.marginMsat, t.marginOff], [CARRIER_PAYOUT_MARGIN_MSAT.regtest, 'reserves']);
});

test('a filer\'s signature over its ask still verifies where the ask arrives (kanban #1386)', async () => {
  const asks = [], w = world({ asks, asker: (p) => ({ node: p.hex, sign: (d) => schnorr.sign(d, p.secret) }) });
  await w.built();
  assert.ok((await w.passOf(others[0])).ok);
  assert.ok(asks.length >= 1);
  for (const a of asks) assert.ok(verify(fromHex(a.asker.sig), askId(a, a.asker.at), fromHex(a.asker.node)), `the ask of ${Object.keys(a).join(', ')}`);
});

test('exactly t shares answer (the accused and the seat down): the fallback goes out with the four of them', async () => {
  const w = world({ down: [accused.hex, seat.hex] });
  await w.built();
  const r = await w.passOf(others[2]);
  assert.ok(r.ok, r.why);
  assert.equal(r.shares, THRESHOLD);
  assert.deepEqual([...r.signers].sort(), others.map((p) => p.hex).sort());
  assert.equal(w.sent.length, 1);
  checkSent(w.sent[0].hex);
});

test('a holder whose own table differs signs nothing: asked, it refuses by its table id, and filing itself, it gathers no one', async () => {
  const deviant = others[0];
  const w = world({ deviant: [deviant.hex] });
  await w.built();
  // IT FILES FIRST: its request names its own table, which no other holder built; its own one share is all it has
  const own = await w.passOf(deviant);
  assert.equal(own.ok, false);
  assert.equal(own.why, `1 of the ${THRESHOLD} shares of that key answered`);
  assert.equal(own.refused.length, LAYOUT.length - 1, 'every other holder refused');
  assert.ok(own.refused.every((x) => /^this seat's own table is /.test(x.why)), own.refused.map((x) => x.why).join('; '));
  assert.equal(w.sent.length, 0);
  // ANOTHER FILES: the deviant refuses by its table id, and the other seven shares sign
  const filed = await w.passOf(others[1]);
  assert.ok(filed.ok, filed.why);
  assert.ok(!filed.signers.includes(deviant.hex), 'its share is not in the signature');
  const mine = w.seats.get(deviant.hex).run.served(startHex);
  const request = { kind: 'fallback', start: startHex, proof: toHex(proofBytes), tableId: w.seats.get(others[1].hex).run.served(startHex).fallback.tableId };
  assert.notEqual(mine.fallback.tableId, request.tableId, 'two readings, two tables');
  const asked = await w.seats.get(deviant.hex).signer.takeCommit(request);
  assert.equal(asked.ok, false);
  assert.equal(asked.why, `this seat's own table is ${mine.fallback.tableId.slice(0, 16)}, not ${request.tableId.slice(0, 16)}`);
  assert.equal(w.sent.length, 1, 'the fallback went out without it');
  const tx = checkSent(w.sent[0].hex);
  assert.equal(toHex(arbitrationCommitmentIn([tx.outputs[0]]).hint), request.tableId, 'under the majority\'s table');
});

test('fewer than t shares answer: no spend, and a holder asked before the clock has run refuses', async () => {
  const w = world({ down: [accused.hex, seat.hex, others[3].hex] });
  await w.built();
  for (const p of others.slice(0, 3)) {
    const r = await w.passOf(p);
    assert.equal(r.ok, false);
    assert.equal(r.why, `3 of the ${THRESHOLD} shares of that key answered`);
  }
  assert.equal(w.sent.length, 0, 'nothing sent');
  const early = world({ tip: START_HEIGHT + clocks.fallbackBlocks - 2 });
  assert.deepEqual(await early.passOf(others[0]), undefined, 'a holder files nothing before the fallback opens');
  const said = await early.seats.get(others[1].hex).signer.takeCommit({ kind: 'fallback', start: startHex, proof: toHex(proofBytes), tableId: '00'.repeat(32) });
  assert.equal(said.why, 'that hold\'s fallback has not opened yet');
});

test('#6109: a holder that cannot read the losses files and signs no fallback, and files it once it can', async () => {
  const unread = LAYOUT.map(([p]) => p.hex), w = world({ unread });
  for (const p of others) assert.match((await w.passOf(p)).why, /^the losses cannot be read yet: no seat answers$/);
  assert.equal(w.sent.length, 0, 'nothing sent');
  unread.splice(0, unread.length, others[3].hex);
  await w.built();
  const request = { kind: 'fallback', start: startHex, proof: toHex(proofBytes), tableId: w.seats.get(others[0].hex).run.served(startHex).fallback.tableId };
  assert.equal((await w.seats.get(others[3].hex).signer.takeCommit(request)).why,
    'this seat\'s own pass has built no table for that start: the losses cannot be read yet: no seat answers: ask again after its next pass', 'asked, it says why its pass built none');
  for (const p of others) await w.passOf(p);
  assert.equal(w.sent.length, 1, 'it goes out without the one that still cannot');
  checkSent(w.sent[0].hex);
});

test('kanban #7530: a holder answers from the table of its own pass, this one or the one before: after two passes that do not come to the bond it signs nothing', async () => {
  const blind = [], w = world({ blind });
  await w.built();
  const holder = w.seats.get(others[1].hex), request = { kind: 'fallback', start: startHex, proof: toHex(proofBytes), tableId: holder.run.served(startHex).fallback.tableId };
  blind.push(others[1].hex);
  assert.equal(await w.passOf(others[1]), undefined, 'it cannot judge the proof now: this pass builds nothing');
  assert.equal((await holder.signer.takeCommit(request)).why, undefined, 'the table of the pass before');
  await w.passOf(others[1]);
  assert.equal((await holder.signer.takeCommit(request)).why, 'this seat\'s own pass has built no table for that start: ask again after its next pass');
});

test('kanban #7530: a holder whose build fails after one that held signs the earlier table no more, and says why', async () => {
  const unread = [], w = world({ unread });
  await w.built();
  const holder = w.seats.get(others[1].hex), request = { kind: 'fallback', start: startHex, proof: toHex(proofBytes), tableId: holder.run.served(startHex).fallback.tableId };
  assert.equal((await holder.signer.takeCommit(request)).why, undefined);
  unread.push(others[1].hex);
  await w.passOf(others[1]);
  assert.equal((await holder.signer.takeCommit(request)).why, 'this seat\'s own pass has built no table for that start: the losses cannot be read yet: no seat answers: ask again after its next pass');
});

test('kanban #1201: a copy with another witness, refused as txn-same-nonwitness-data-in-mempool, counts as sent and is not filed again', async () => {
  // THE SAME TXID, ANOTHER HOLDER'S SIGNATURE: bitcoind refuses it by that reason, and main.js chainSend words it so
  const w = world({ refusal: 'the mempool refuses it: txn-same-nonwitness-data-in-mempool' });
  await w.built();
  const first = await w.passOf(others[0]);
  assert.ok(first && first.ok, first && first.why);
  for (const p of others.slice(1)) {
    const r = await w.passOf(p);
    assert.ok(r && r.ok, r && r.why);
    assert.equal(r.txid, first.txid, 'the txid in the mempool');
    const row = w.dbs.get(p.hex).prepare('SELECT sent FROM slash_spends WHERE start = ? AND path = ?').get(startHex, 'fallback');
    assert.equal(row.sent, first.txid, 'its own record says sent');
    assert.equal(await w.passOf(p), undefined, 'and it files nothing again');
  }
  assert.equal(w.sent.length, 1, 'one transaction on the chain');
});

test('kanban #6134: a fallback one holder gathered and kept back is read by every other holder when it confirms, also after each has built another table since', async () => {
  const bad = others[1], away = [], mined = [];
  const w = world({ down: away, txOut: async (txid, vout) => { if (txid === startHex && !mined.length) return { sats: BOND, script: hold.script, confirmations: 145 }; const tx = mined.find((x) => x.txid === txid); return tx && tx.outputs[vout] ? { sats: tx.outputs[vout].value, script: toHex(tx.outputs[vout].script), confirmations: 1 } : null; } });
  await w.built();
  const first = await w.passOf(bad);              // signed by the others, and shown to nobody
  assert.ok(first.ok, first.why);
  const X = w.seats.get(bad.hex).run.served(startHex).fallback.tableId, honest = LAYOUT.map(([p]) => p).filter((p) => p !== bad);
  away.push(bad.hex, [...others].sort((a, b) => (a.hex < b.hex ? -1 : 1)).find((p) => p !== bad).hex);   // a carrier goes down: every table built from now on names another
  const up = honest.filter((p) => !away.includes(p.hex));
  for (let i = 0; i < 2; i++) for (const p of up) await w.passOf(p);
  assert.ok(up.every((p) => w.seats.get(p.hex).run.served(startHex).fallback.tableId !== X), 'each has another table of its own now');
  const tx = parseTransaction(fromHex(w.sent[0].hex));
  mined.push({ txid: w.sent[0].txid, outputs: tx.outputs });
  const read = [];
  for (const p of up) read.push(await w.seats.get(p.hex).run.confirmedOf(startHex));
  assert.deepEqual(read.map((t) => t && t.tableId), up.map(() => X));
});

test('kanban #6134: a holder that gathered and sent a fallback reads it when it confirms, though it has signed another since and no other seat answers; its own row stays the one it sent (kanban #7530)', async () => {
  const [me] = LAYOUT[0], away = [], mined = [];
  const w = world({ down: away, txOut: async (txid, vout) => { if (txid === startHex && !mined.length) return { sats: BOND, script: hold.script, confirmations: 145 }; const tx = mined.find((x) => x.txid === txid); return tx && tx.outputs[vout] ? { sats: tx.outputs[vout].value, script: toHex(tx.outputs[vout].script), confirmations: 1 } : null; } });
  await w.built();
  assert.ok((await w.passOf(me)).ok);
  const run = w.seats.get(me.hex).run, X = run.served(startHex).fallback.tableId;
  away.push(...[...others].sort((a, b) => (a.hex < b.hex ? -1 : 1)).filter((p) => p !== me).slice(0, 2).map((p) => p.hex));   // its carriers go down
  assert.equal(await w.passOf(me), undefined, 'it files no more, and its next pass builds the table without them');
  const other = LAYOUT.map(([p]) => p).find((p) => p !== me && !away.includes(p.hex));
  await w.passOf(other);
  const Y = w.seats.get(other.hex).run.served(startHex).fallback.tableId;
  assert.notEqual(Y, X);
  assert.equal(w.dbs.get(me.hex).prepare('SELECT COUNT(*) AS n FROM slash_fallback_given WHERE table_id = ?').get(Y).n, 1, 'asked for that table, it signed it');
  assert.deepEqual([run.served(startHex).fallback.tableId, run.served(startHex).fallback.sent], [X, w.sent[0].txid], 'the row of the table that is on its way stays, and says sent');
  assert.equal(w.dbs.get(me.hex).prepare('SELECT COUNT(*) AS n FROM slash_tables WHERE table_id IN (?, ?)').get(X, Y).n, 2, 'the bytes of both are kept');
  mined.push({ txid: w.sent[0].txid, outputs: parseTransaction(fromHex(w.sent[0].hex)).outputs });
  away.push(...LAYOUT.map(([p]) => p.hex).filter((k) => k !== me.hex && !away.includes(k)));
  assert.equal((await run.confirmedOf(startHex)).tableId, X);
});

test('kanban #7530: a fallback this seat\'s own node has dropped, with the hold still there, is filed again, as this pass builds it; one its node holds, or whose hold is gone, is not', async () => {
  const [me] = LAYOUT[0], held = new Map(), away = [], state = { gone: false };
  const w = world({ held, down: away, txOut: async (t, v) => (t === startHex && v === 0 && state.gone ? null : { confirmations: 1 }) });
  const row = (p) => w.seats.get(p.hex).run.served(startHex).fallback;
  await w.built();
  assert.ok((await w.passOf(me)).ok);
  for (const [p] of LAYOUT) await w.passOf(p);
  const X = row(me).tableId, first = w.sent[0].txid;
  assert.deepEqual(LAYOUT.map(([p]) => row(p).sent), LAYOUT.map(() => first), 'every holder has it as sent');
  assert.equal(w.sent.length, 1);
  assert.equal(await w.passOf(me), undefined, 'its node holds it: it asks nobody for a signature again');
  // every node drops it, the hold is still there: the first holder to pass files it again, the same transaction, and the others see it in their node
  held.delete(first);
  const again = await w.passOf(me);
  assert.ok(again && again.ok, again && again.why);
  for (const [p] of LAYOUT) await w.passOf(p);
  assert.deepEqual(w.sent.map((x) => x.txid), [first, first]);
  // dropped once more, and two carriers are gone by now: what is filed is the table this pass builds, and the row says so
  held.delete(first);
  away.push(...[...others].sort((a, b) => (a.hex < b.hex ? -1 : 1)).filter((p) => p !== me).slice(0, 2).map((p) => p.hex));
  await w.built();
  const other = await w.passOf(me);
  assert.ok(other && other.ok, other && other.why);
  assert.notEqual(row(me).tableId, X);
  assert.deepEqual([row(me).sent, w.sent.length], [w.sent[2].txid, 3], 'the row is the table that is on its way now');
  // dropped, but the hold is gone: a block has a spend of it, and nothing is filed
  held.delete(w.sent[2].txid);
  state.gone = true;
  assert.equal(await w.passOf(me), undefined);
  assert.equal(w.sent.length, 3);
});

// ---- ONE BOND OF A ROUND AFTER THE OTHER (RULED 2026-12-26, kanban #7530) ----
/** One chain for a world of two bonds: a hold is unspent until `mine(sent)` puts a fallback that was sent into a block, at the tip. */
const chainOf = (tip = START_HEIGHT + clocks.fallbackBlocks) => {
  const c = { tip, mined: [] };
  c.txOut = async (t, v) => {
    const by = c.mined.find((m) => m.txid === t);
    if (by) return by.outputs[v] ? { sats: by.outputs[v].value, script: toHex(by.outputs[v].script), confirmations: c.tip - by.at + 1 } : null;
    if (c.mined.some((m) => m.spends === t)) return null;
    return t === startHex ? { confirmations: c.tip - START_HEIGHT + 1 } : t === start2Hex ? { confirmations: c.tip - START_HEIGHT } : null;
  };
  c.mine = (sent) => { const tx = parseTransaction(fromHex(sent.hex)); c.mined.push({ txid: sent.txid, outputs: tx.outputs, spends: toHex([...tx.inputs[0].previousTxid].reverse()), at: c.tip }); };
  return c;
};
const owes = (msat) => ({ ok: true, losses: new Map(msat ? [[player.hex, msat]] : []), entryIds: new Map([[player.hex, b32(0x31)]]) });
const tableOf = (w, p, start) => { const f = w.seats.get(p.hex).run.served(start).fallback; return f ? decodeSlashPayoutTable(fromHex(f.table)).entries.map((e) => e.lossMsat) : null; };
const fallbacksOf = async (w, p) => (await w.seats.get(p.hex).run.pass()).filter((x) => x.path === 'fallback');
const ask2 = { kind: 'fallback', start: start2Hex, proof: toHex(proof2), tableId: '00'.repeat(32) };
const WAITS = `an earlier slash of that round is not spent yet: this table waits for it until height ${START_HEIGHT + clocks.fallbackBlocks + 6}`;

test('kanban #7530: the second bond of a round gets no table while the first is unspent, in the mempool too: the door says why and the losses are not read for it; on the block\'s table it is built, and both pay the player once', async () => {
  // `first`: what the reader says until the first bond's fallback is filed. With 0 the loss comes in after that, the case where the tables of two bonds paid it twice or not at all
  for (const first of [LOSS, 0n]) {
    const c = chainOf(), reads = new Map(LAYOUT.map(([p]) => [p.hex, 0]));
    let owed = first;
    const w = world({ second: {}, tip: () => c.tip, txOut: c.txOut, lossesOf: (k) => { reads.set(k, reads.get(k) + 1); return owes(owed); } });
    const tables = (start) => LAYOUT.map(([p]) => tableOf(w, p, start)), each = (x) => LAYOUT.map(() => x), paysFirst = first ? [LOSS] : [];
    await w.built();
    assert.deepEqual([tables(startHex), tables(start2Hex)], [each(paysFirst), each(null)], 'every holder has the first bond\'s table and none of the second');
    assert.deepEqual(LAYOUT.map(([p]) => reads.get(p.hex)), each(1), 'one reading: the bond that waits costs none');
    for (const [p] of LAYOUT) assert.equal((await w.seats.get(p.hex).signer.takeCommit(ask2)).why, `this seat's own pass has built no table for that start: ${WAITS}: ask again after its next pass`);
    // the first bond's fallback is filed: in every node's mempool it is still no fact
    const filed = await fallbacksOf(w, others[0]);
    assert.deepEqual(filed.map((x) => [x.start, x.ok, x.why]), [[startHex, true, undefined], [start2Hex, false, WAITS]]);
    owed = LOSS;
    await w.built();
    assert.deepEqual(tables(start2Hex), each(null), 'on its way is not spent');
    // a block has it: every holder builds the second bond on what that table paid, and it is filed
    c.mine(w.sent[0]); c.tip++;
    await w.built();
    const paysSecond = first ? [] : [LOSS];
    assert.deepEqual(tables(start2Hex), each(paysSecond));
    assert.deepEqual((await fallbacksOf(w, others[0])).map((x) => [x.start, x.ok]), [[start2Hex, true]]);
    const out = w.sent.map((x) => decodeSlashPayoutTable(fromHex(w.seats.get(others[0].hex).run.served(x.txid === w.sent[0].txid ? startHex : start2Hex).fallback.table)).entries.map((e) => e.lossMsat));
    assert.deepEqual(out, [paysFirst, paysSecond], 'two fallbacks went out, and together they pay the player 300,000 sat once');
  }
});

test('kanban #7530: an earlier bond\'s table that went out pays the player nothing and every holder has built another since: unspent or on its way the later bond waits, and on the block every holder builds the fallback that pays in full, those that signed nothing of it too', async () => {
  const EARLIER = { start: 'e1'.repeat(32), height: START_HEIGHT - 2, proofId: b32(0xe2) }, holdScript = fromHex(`5120${'e7'.repeat(32)}`);
  const earlierTable = (lossMsat) => ({ networkId: NETWORK_ID_REGTEST, roundId, proofId: EARLIER.proofId, bondTxid: b32(0xe3), bondVout: 1, entries: lossMsat ? [{ entryId: b32(0x31), playerPubkey: player.key, lossMsat }] : [],
    reserves: [], marginMsat: 0n, marginOff: 'reserves', outputs: [{ value: 990_000n, script: fromHex(`5120${'e9'.repeat(32)}`), pays: 'player_carrier' }] });
  const spendOf = (table) => {
    const spend = holdSlashSpend({ path: 'fallback', hold: { txid: fromHex(EARLIER.start).reverse(), vout: 0, value: BOND, script: holdScript }, proofId: EARLIER.proofId, slashHeight: EARLIER.height, table, tableId: slashPayoutTableId(table), clocks });
    const raw = serializeSpend({ ...spend.tx, witnesses: [[new Uint8Array(64)]] });
    return { table, tableId: toHex(slashPayoutTableId(table)), bytes: encodeSlashPayoutTable(table), raw, txid: toHex([...parseTransaction(raw).txid].reverse()) };
  };
  // the table that went out was built before the losses were in; the one every holder's last pass built pays the player the whole loss. Three of the six holders signed the first
  const sent = spendOf(earlierTable(0n)), rebuilt = spendOf(earlierTable(LOSS)), signers = [accused, seat, others[0]];
  const paid = async (held, mined) => {
    const w = world({ held, txOut: async (t, v) => (t === EARLIER.start ? (mined ? null : { confirmations: 3 }) : t === sent.txid ? (mined && v === 1 ? { sats: 990_000n, script: toHex(sent.table.outputs[0].script), confirmations: 1 } : null) : t === rebuilt.txid ? null : { confirmations: 1 }) });
    for (const [p] of LAYOUT) {
      const db = w.dbs.get(p.hex);
      db.prepare('INSERT INTO slash_holds (start, height, round_id, proof_id, node, bond, seen_ms, census_key, rate, hold_script, hold_value, slash_height) VALUES (?, ?, ?, ?, ?, ?, 0, ?, 2, ?, ?, ?)')
        .run(EARLIER.start, EARLIER.height, toHex(roundId), toHex(EARLIER.proofId), accused.hex, 'b:1', census.hex, holdScript, Number(BOND), EARLIER.height);
      db.prepare("INSERT INTO slash_spends (start, path, table_id, tbl, txid, fee, made_ms) VALUES (?, 'fallback', ?, ?, ?, 0, 0)").run(EARLIER.start, rebuilt.tableId, rebuilt.bytes, rebuilt.txid);
      if (!signers.includes(p)) continue;
      db.prepare('INSERT OR IGNORE INTO slash_tables (table_id, bytes) VALUES (?, ?)').run(sent.tableId, sent.bytes);
      db.prepare('INSERT INTO slash_fallback_given (start, table_id) VALUES (?, ?)').run(EARLIER.start, sent.tableId);
    }
    await w.built();
    // a second pass of each: a holder that signed nothing of the table in the block has asked the others for it by then
    if (mined) await w.built();
    const first = await w.passOf(others[0]);
    return { first, w, tables: LAYOUT.map(([p]) => tableOf(w, p, startHex)) };
  };
  const waits = new RegExp(`an earlier slash of that round is not spent yet: this table waits for it until height ${EARLIER.height + clocks.fallbackBlocks + 6}`);
  for (const [name, held] of [['unspent', new Map()], ['the signed table on its way', new Map([[sent.txid, sent.raw]])], ['the newer table on its way', new Map([[rebuilt.txid, rebuilt.raw]])]]) {
    const got = await paid(held, false);
    assert.deepEqual(got.tables, LAYOUT.map(() => null), `${name}: no holder builds a table of the later bond`);
    assert.match(got.first.why, waits);
    assert.equal(got.w.sent.length, 0);
  }
  const went = await paid(new Map(), true);
  assert.deepEqual(went.tables, LAYOUT.map(() => [LOSS]), 'the block has the table that pays nothing: every holder counts it, whatever it built or signed');
  assert.ok(went.first && went.first.ok, went.first && went.first.why);
  assert.equal(went.w.sent.length, 1, 'and the fallback that pays the player 300,000 sat goes out');
});

test('kanban #7530: four seats of this tree and three that sign a later bond\'s table early, on their own guess of the earlier: the four sign none of it, and the three are not the four the key needs', async () => {
  const seven = [[accused, [1]], [seat, [2]], [others[0], [3]], [others[1], [4]], [others[2], [5]], [others[3], [6]], [person(54), [7]]], early = [others[1], others[2], others[3]], here = seven.map(([p]) => p).filter((p) => !early.includes(p));
  const c = chainOf(), w = world({ second: {}, layout: seven, tip: () => c.tip, txOut: c.txOut });
  await w.built();
  // a seat of an older tree counts what it built for the earlier bond as paid, with the hold still unspent
  for (const p of early) {
    const db = w.dbs.get(p.hex), own = db.prepare("SELECT table_id, txid FROM slash_spends WHERE start = ? AND path = 'fallback'").get(startHex);
    db.prepare("INSERT INTO slash_confirmed (start, path, table_id, txid, height) VALUES (?, 'fallback', ?, ?, ?)").run(startHex, own.table_id, own.txid, c.tip);
  }
  await w.built();
  assert.deepEqual(seven.map(([p]) => tableOf(w, p, start2Hex)), seven.map(([p]) => (early.includes(p) ? [] : null)), 'the three have a table of the second bond, the four have none');
  const tried = (await fallbacksOf(w, early[0])).find((x) => x.start === start2Hex);
  assert.equal(tried.ok, false);
  assert.match(tried.why, /3 of 4|only 3|shares/, tried.why);
  for (const p of here) assert.equal(w.dbs.get(p.hex).prepare('SELECT count(*) AS n FROM slash_fallback_given WHERE start = ?').get(start2Hex).n, 0, 'no signature for the second bond');
  assert.equal(w.sent.filter((x) => toHex([...parseTransaction(fromHex(x.hex)).inputs[0].previousTxid].reverse()) === start2Hex).length, 0, 'no spend of the second hold goes out');
});

test('kanban #7530: the first bond is given up 6 blocks after its fallback opened and filed after that: the second pays the whole loss beside it, and the test shows what that costs', async () => {
  const end = START_HEIGHT + clocks.fallbackBlocks + 6, c = chainOf(end - 1);
  const w = world({ second: {}, tip: () => c.tip, txOut: c.txOut });
  const tables = (start) => LAYOUT.map(([p]) => tableOf(w, p, start)), each = (x) => LAYOUT.map(() => x);
  // no holder files in all that time (`built` asks nobody for a signature)
  await w.built();
  assert.deepEqual([tables(startHex), tables(start2Hex)], [each([LOSS]), each(null)], 'one block before the end the second bond still waits');
  c.tip = end;
  await w.built();
  assert.deepEqual([tables(startHex), tables(start2Hex)], [each([LOSS]), each([LOSS])], 'given up: the first counts as nothing, and the second pays the whole loss');
  const filed = await fallbacksOf(w, others[0]);
  assert.deepEqual(filed.map((x) => [x.start, x.ok]), [[startHex, true], [start2Hex, true]], JSON.stringify(filed.map((x) => x.why)));
  assert.equal(w.sent.length, 2, 'THE COST: both go out, 600,000 sat for a loss of 300,000, the second 300,000 out of the later bond');
});

test('the release fallback is asked with the generation its holders sign with (kanban #6184)', async () => {
  const w = world({ generationAt: () => ({ epoch: 3, height: 1 }) });
  await w.built();
  const before = gathersOf('fallback').length;
  const out = await w.passOf(others[0]);
  assert.ok(out && out.ok, out && out.why);
  const mine = gathersOf('fallback').slice(before);
  assert.equal(mine.length, 1);
  handedOver(mine[0], { epoch: 3, layout: LAYOUT.map(([p, xs]) => [p.hex, xs]), urlOf: (k) => `http://seat-${k}` });
});
