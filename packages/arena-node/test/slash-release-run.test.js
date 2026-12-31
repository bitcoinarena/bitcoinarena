// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A STARTED BOND LEAVES ITS HOLD BY A RELEASE OR A FALLBACK, AND ITS CARRIERS PAY (spec 5A.3B, kanban #972, decision #1083). Real keys, real BIP-341 sighashes and real hold outputs: the
// signers sign bytes they built themselves, so a stub would measure nothing. Bitcoin's own answer is the regtest harness's (tools/slash-release-regtest.mjs); here, what every
// signer builds and whether the bytes agree.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { holdOutputKey, panelThreshold, slashStartLeaf, tapLeafHash } from '../../arena-protocol/src/bond-script.js';
import { arbitrationCommitment, arbitrationCommitmentIn, holdSlashSpend } from '../../arena-protocol/src/arbitration-tx.js';
import { serializeSpend } from '../../arena-protocol/src/bond-spend.js';
import { decodeSlashPayoutTable, encodeSlashEscrowOutputs, encodeSlashPayoutTable, slashPayoutTableId, TWO_RESULTS } from '../../arena-protocol/src/slash.js';
import { carrierPegInId } from '../../arena-protocol/src/census-key.js';
import { carrierMarginOf } from '../../arena-protocol/src/slash-presig.js';
import { carrierSlices, holdSpendDigest, releaseWitness, signedHoldSpend, slashEscrowOutput, slashHoldSpend, startFeeRate, vsizeOfSpend } from '../../arena-protocol/src/slash-release.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { taggedHash, toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { tweakPoint } from '../src/curve.js';
import { SLASH_CLOSE_SEC } from '../src/slash-held-run.js';
import { createSlashRelease } from '../src/slash-release-run.js';
import { startedIn } from '../src/slash-starts.js';
import { byWhoSat } from '../src/arbiter.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const person = (n) => { const secret = taggedHash('ARENA/test/ReleaseRun', Uint8Array.from([n])); return { secret, key: schnorr.getPublicKey(secret), hex: toHex(schnorr.getPublicKey(secret)) }; };
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const clocks = { holdBlocks: 1, returnBlocks: 36, fallbackBlocks: 24 };
const A = [1, 2, 3, 4].map(person), B = [5, 6, 7, 8].map(person);
const panels = { panelA: A.map((p) => p.key), panelB: B.map((p) => p.key) };
const accused = person(40), census = person(41);
const BOND = 1_000_000n, MATURITY = 600, START_HEIGHT = 400, SLASH_HEIGHT = 399;
const hold = holdOutputKey({ ownerKey: accused.key, censusKey: census.key, ...panels, bondMaturity: MATURITY, ...clocks }, { tweakPoint });
const proofBytes = Uint8Array.from([9, 9, 9]);
const proofId = taggedHash('ARENA/v1/SlashProof', proofBytes);
const roundId = b32(0x51);
const bond = { txid: b32(0x71), vout: 1 };
const feeCoin = { txid: b32(0x72), vout: 0, value: 700n, script: fromHex(`5120${'73'.repeat(32)}`) };

// THE START AS A SEAT FILES IT: the bond by its slash leaf, a fee coin, output 0 the whole bond to the round's hold, the proof's OP_RETURN
const startTx = { version: 2, locktime: 0, inputs: [{ txid: bond.txid, vout: bond.vout, sequence: 0xfffffffd }, { txid: feeCoin.txid, vout: 0, sequence: 0xfffffffd }],
  outputs: [{ value: BOND, script: hold.script }, arbitrationCommitment(proofId, SLASH_HEIGHT, new TextEncoder().encode('arena'))] };
const startRaw = serializeSpend({ ...startTx, witnesses: [[new Uint8Array(64), new Uint8Array(65), slashStartLeaf(accused.key, census.key), new Uint8Array(65)], [new Uint8Array(64), new Uint8Array(34), new Uint8Array(33)]] });
const startTxid = parseTransaction(startRaw).txid;
const startHex = toHex([...startTxid].reverse());
/** The same start under other clocks: its hold is another script, so it is another transaction. */
const startUnder = (c) => {
  if (c === clocks) return { raw: startRaw, txid: startTxid, hex: startHex };
  const raw = serializeSpend({ ...startTx, outputs: [{ value: BOND, script: holdOutputKey({ ownerKey: accused.key, censusKey: census.key, ...panels, bondMaturity: MATURITY, ...c }, { tweakPoint }).script }, startTx.outputs[1]], witnesses: parseTransaction(startRaw).witnesses });
  return { raw, txid: parseTransaction(raw).txid, hex: toHex([...parseTransaction(raw).txid].reverse()) };
};

const player = person(60), other = person(61);
const fedA = 'fa'.repeat(32), fedB = 'fb'.repeat(32);
const scriptOfKey = (k, fid) => fromHex(`5120${toHex(taggedHash('ARENA/test/PegIn', Uint8Array.from([...fromHex(k), ...fromHex(fid)])))}`);
const reserveKey = (fid) => Uint8Array.from([0x02, ...fromHex(fid)]);
const federations = [{ federation: fedA, status: 'OPEN', reserveKey: toHex(reserveKey(fedA)), reserveSats: '100000', exposureCapSats: '1000000' },
  { federation: fedB, status: 'OPEN', reserveKey: toHex(reserveKey(fedB)), reserveSats: '500000', exposureCapSats: '1000000' }];
const contract = { federationId: fromHex(fedA), slashRemainder: 'SPLIT', minScore: 1, censusHeight: 300 };
const LOSS = 300_000_000n;

test('the start\'s fee rate is its fee over its size, rounded up, never under 1 sat/vB', () => {
  const vsize = vsizeOfSpend({ ...startTx, inputs: startTx.inputs, witnesses: parseTransaction(startRaw).witnesses });
  const rate = startFeeRate({ startRaw, prevouts: [{ value: BOND }, { value: 700n }] });
  assert.equal(rate, (700n + BigInt(vsize) - 1n) / BigInt(vsize));
  assert.equal(startFeeRate({ startRaw, prevouts: [{ value: BOND }, { value: 1n }] }), 1n, 'the floor');
  assert.throws(() => startFeeRate({ startRaw, prevouts: [{ value: BOND }] }), /every input/);
});

const tableInputs = (carriers, over = {}) => ({ networkId: NETWORK_ID_REGTEST, roundId, bond, filer: { script: feeCoin.script, sats: feeCoin.value },
  carriers, federations: federations.map((f) => ({ ...f, script: scriptOfKey(carriers[0] ? carriers[0].key : A[0].hex, f.federation) })), retired: [],
  escrowScript: slashEscrowOutput({ ...panels, censusKey: census.key, fallbackBlocks: clocks.fallbackBlocks }, { tweakPoint }).script,
  entriesFor: (left) => [{ entryId: b32(0x31), playerPubkey: player.key, lossMsat: LOSS < left * 1000n ? LOSS : left * 1000n }], ...over });
const outpoint = { txid: startTxid, vout: 0, value: BOND };
const releaseOf = (carriers, rate = 3n, over = {}) => slashHoldSpend({ path: 'release', hold, outpoint, panels, proofId, slashHeight: SLASH_HEIGHT, rate, clocks, table: tableInputs(carriers, over) });
const carriersOf = (bonds) => A.map((p, i) => ({ key: p.hex, script: scriptOfKey(p.hex, fedA), bondSats: bonds[i] }));

test('a release is the same bytes every time it is built from the same reading, and its fee is its rate times its own size', () => {
  const x = releaseOf(carriersOf([BOND, BOND, BOND, BOND])), y = releaseOf(carriersOf([BOND, BOND, BOND, BOND]));
  assert.ok(x.ok, x.why);
  assert.equal(toHex(x.bytes), toHex(y.bytes), 'byte-equal tables');
  assert.equal(toHex(x.digest), toHex(y.digest), 'one digest');
  const t = x.table;
  assert.equal(t.outputs.reduce((a, o) => a + o.value, 0n) + x.feeSats, BOND, 'outputs + fee = the bond, exactly');
  assert.deepEqual(t.outputs.map((o) => o.pays), ['filer', 'player_carrier', 'reserves', 'reserves'], 'the filer, the player\'s carrier, then the reserves');
  assert.equal(t.outputs[0].value, 700n, 'the filer is repaid its fee input');
  assert.equal(t.outputs[1].value, 300_000n, 'the loss whole, in sats rounded up');
  // THE RESERVES SPREAD BY LOAD: A at 10 %, B at 50 %; A is filled to B's load first, then both together
  const [ra, rb] = t.outputs.slice(2).map((o) => o.value);
  assert.ok(ra > rb, `the lower load takes more: ${ra} and ${rb}`);
  assert.equal(t.reserves.length, 2);
  // EXACTLY t OF EACH PANEL, REAL SIGNATURES: the size the fee was reckoned on is the signed size
  const sigs = new Map([...A.slice(1), ...B.slice(0, 3)].map((p) => [p.hex, schnorr.sign(x.digest, p.secret)]));
  const witness = releaseWitness({ hold, ...panels, signatures: sigs });
  assert.equal(witness.length, 8 + 2, 'one item per panel key, then the leaf and the control block');
  assert.equal(witness.slice(0, 8).filter((w) => w.length === 64).length, 2 * panelThreshold(4), 'exactly t of each');
  const { raw } = signedHoldSpend({ spend: x.spend, witness });
  const parsed = parseTransaction(raw);
  assert.equal(vsizeOfSpend({ ...x.spend.tx, witnesses: parsed.witnesses }), x.vsize);
  assert.equal(x.feeSats, 3n * BigInt(x.vsize));
  const said = arbitrationCommitmentIn([parsed.outputs[0]]);
  assert.equal(toHex(said.proofId), toHex(proofId)); assert.equal(said.slashHeight, SLASH_HEIGHT); assert.equal(toHex(said.hint), toHex(x.tableId), 'its OP_RETURN names the table');
  assert.equal(parsed.inputs[0].sequence, clocks.holdBlocks);
  assert.throws(() => releaseWitness({ hold, ...panels, signatures: new Map([...sigs].slice(0, 5)) }), /panel B must give/);
});

test('a reading that differs builds other bytes: one more carrier, or another load', () => {
  const x = releaseOf(carriersOf([BOND, BOND, BOND, BOND]));
  const fewer = releaseOf(carriersOf([BOND, BOND, BOND, BOND]).slice(1));
  assert.notEqual(toHex(x.tableId), toHex(fewer.tableId));
  const loads = slashHoldSpend({ path: 'release', hold, outpoint, panels, proofId, slashHeight: SLASH_HEIGHT, rate: 3n, clocks,
    table: { ...tableInputs(carriersOf([BOND, BOND, BOND, BOND])), federations: federations.map((f) => ({ ...f, reserveSats: '0', script: scriptOfKey(A[0].hex, f.federation) })) } });
  assert.notEqual(toHex(x.tableId), toHex(loads.tableId));
});

test('a carrier carries no more than its own bond, and a loss is cut across carriers in score order', () => {
  const x = releaseOf(carriersOf([100_000n, 150_000n, BOND, BOND]));
  assert.ok(x.ok, x.why);
  const slices = carrierSlices(x.table);
  assert.deepEqual(slices.map((c) => c.value), [100_000n, 150_000n, 50_000n]);
  assert.deepEqual(slices.map((c) => c.slices.map((s) => s.msat)), [[100_000_000n], [150_000_000n], [50_000_000n]]);
  assert.ok(slices.every((c) => c.slices.every((s) => toHex(s.playerPubkey) === player.hex)));
});

test('a fallback carries the same OP_RETURN fields and a table of the same format, signed by one key', () => {
  const f = slashHoldSpend({ path: 'fallback', hold, outpoint, proofId, slashHeight: SLASH_HEIGHT, rate: 3n, clocks,
    table: { ...tableInputs(carriersOf([BOND, BOND, BOND, BOND])), escrowScript: slashEscrowOutput({ censusKey: census.key, fallbackBlocks: clocks.fallbackBlocks }, { tweakPoint }).script } });
  assert.ok(f.ok, f.why);
  assert.equal(f.spend.tx.inputs[0].sequence, clocks.fallbackBlocks);
  assert.equal(toHex(f.digest), toHex(holdSpendDigest({ spend: f.spend, hold, path: 'fallback' })));
  assert.ok(f.vsize < releaseOf(carriersOf([BOND, BOND, BOND, BOND])).vsize, 'one signature is smaller than t + t');
  assert.equal(decodeSlashPayoutTable(f.bytes).proofId.length, 32);
  assert.throws(() => slashEscrowOutput({}, { tweakPoint }), /census key/);
});

// ---- THE RUN: eight panel members, each with its own store, reading each other at their doors ----
function world({ startGiven = null, coinSats = 700n, coinScript = feeCoin.script, lossesOk = true, federationsOf = async () => federations, tip = () => START_HEIGHT + 1, cut = () => false, serve = (k, body) => body, handles = undefined, logs = null,
  portOf = null, hang = () => false, keyOf = reserveKey, txOut = undefined, chainTimeAt = null, strangers = new Map(), offence = 'X', rules = contract, steppedOut = false, feeCoinRead = true, prevoutsOf = undefined, held = new Map(), spenderOf = undefined, clocksOf = clocks, judgeOf = () => async () => ({ verdict: true, held: { offence } }) } = {}) {
  let lossReads = 0;
  const start = startGiven || startUnder(clocksOf);
  const members = [...A, ...B];
  const runs = new Map();
  const sent = [], kept = [], paid = [];
  const urlOf = (k) => `http://seat-${k}`;
  // `cut(from, to, path)`: that seat's door does not answer that asker (a timeout, as on the #972 run); `serve(k, body)` what seat k's /slash-release says
  const fetchOf = (from) => async (url) => {
    const u = new URL(url); const k = u.host.slice(5);
    if (cut(from, k, u.pathname)) throw new Error('The operation was aborted due to timeout');
    const run = runs.get(k);
    const answer = (body, status = 200) => ({ ok: status === 200, status, json: async () => body, text: async () => JSON.stringify(body) });
    if (strangers.has(k)) return answer(strangers.get(k)());
    if (!run) return answer({ why: 'no such seat' }, 404);
    if (u.pathname === '/slash-release') return answer(serve(k, JSON.parse(JSON.stringify(run.served(u.searchParams.get('start'))))));
    if (u.pathname === '/slash-pegin') { try { return answer(await run.ownPegIn(u.searchParams.get('start'), u.searchParams.get('federation'), u.searchParams.get('use') || 'players')); } catch (e) { return answer({ why: e.message }, 409); } }
    return answer({}, 404);
  };
  const started = { pubkey: accused.key, txid: bond.txid, vout: bond.vout, bondSats: String(BOND), script: fromHex(`5120${'74'.repeat(32)}`), hold: { txid: toHex(start.txid), vout: 0, height: START_HEIGHT },
    advert: { bondScriptTemplateVersion: 3, censusKey: census.key, ownerPubkey: accused.key, bondMaturityHeight: MATURITY } };
  // `steppedOut`: the accused's newest advertisement says serving = false, so the census at the tip leaves its node out and the started bond is among what it left out (main.js censusStartedAt)
  const entries = [...(steppedOut ? [] : [started]),
  ...members.map((p) => ({ pubkey: p.key, txid: b32(1), vout: 0, bondSats: String(BOND), advert: { bondScriptTemplateVersion: 3, censusKey: census.key, ownerPubkey: accused.key, bondMaturityHeight: MATURITY } })),
  ...[...strangers.keys()].map((hex) => ({ pubkey: fromHex(hex), txid: b32(1), vout: 0, bondSats: String(BOND), advert: {} }))];
  const feeFunding = serializeSpend({ version: 2, locktime: 0, inputs: [{ txid: b32(9), vout: 0, sequence: 0 }], outputs: [{ value: coinSats, script: coinScript }], witnesses: [[new Uint8Array(64)]] });
  // `held`: the transactions this seat's own node holds beside the start's, in its mempool or in a block (display txid -> bytes)
  // `feeCoinRead` false: the seat's node has no transaction index and the fee coin is older than the blocks it reads for one; `prevoutsOf` what the start's own block says its inputs spent
  const rawTx = async (txid) => (txid === start.hex ? start.raw : feeCoinRead && txid === toHex([...feeCoin.txid].reverse()) ? feeFunding : held.get(txid) ?? null);
  const spentByStart = async () => [{ value: BOND, script: started.script }, parseTransaction(feeFunding).outputs[0]];
  // EACH SEAT'S STORE OUTLIVES ITS RUN: `restart(k)` makes seat k's run again on the same store, as a stopped seat comes back (kanban #1192)
  const dbs = new Map(members.map((p) => [p.hex, new DatabaseSync(':memory:')]));
  const make = (p) => {
    let made = 0;
    const port = { peginAddress: async () => `addr-${p.hex}-${made++}`, peginClaim: async () => ({ claimedMsat: 400_000_000n }),
      payouts: async (list) => { paid.push({ carrier: p.hex, list }); return { txid: 'cc'.repeat(32), payouts: list.map((x, i) => ({ refundPk: x.key, outIdx: i, contractId: `c${i}` })) }; } };
    // `portOf(p, port, paid)`: the carrier's client as a test makes it (kanban #1174: a tool whose answer is lost after it paid)
    if (portOf) Object.assign(port, portOf(p, port, paid));
    runs.set(p.hex, createSlashRelease({ key: p.key, secret: p.secret, networkId: NETWORK_ID_REGTEST, clocks: clocksOf, db: dbs.get(p.hex), tweakPoint,
      tipHeight: async () => tip(), entriesAtTip: async () => entries, rawTx, unspent: async () => true, txOut, chainTimeAt, spenderOf,
      ...(steppedOut ? { startedAtTip: async () => startedIn({ entries, excluded: [{ ...started, step: 'update', why: 'the newest update of that node says serving = false' }] }) } : {}), ...(prevoutsOf ? { prevoutsOf: prevoutsOf === true ? spentByStart : prevoutsOf } : {}),
      fetchProof: async () => proofBytes, judge: Object.assign(judgeOf(p.hex), { read: () => ({ ok: true, roundId, contract: rules }) }),
      panelsOf: () => ({ ok: true, ...panels }), ...(handles ? { handles } : {}), ...(logs ? { log: (l) => logs.push(l) } : {}), lossesFor: async () => (lossReads++, (typeof lossesOk === 'function' ? lossesOk(p.hex) : lossesOk) ? { ok: true, losses: new Map([[player.hex, LOSS]]), entryIds: new Map([[player.hex, b32(0x31)]]) } : { ok: false, why: 'no seat answers' }),
      federations: federationsOf, portFor: async () => port, scriptOf: (address) => fromHex(`5120${toHex(taggedHash('ARENA/test/Address', new TextEncoder().encode(address)))}`),
      reserveKeyOf: async (fid) => keyOf(fid), keepReserveRow: (row) => kept.push({ carrier: p.hex, row }), urlOf, send: async (hex) => { sent.push({ by: p.hex, hex }); if (hang(p.hex)) return new Promise(() => {}); return toHex([...parseTransaction(fromHex(hex)).txid].reverse()); }, fetchFn: fetchOf(p.hex) }));
  };
  for (const p of members) make(p);
  return { runs, members, sent, kept, paid, lossReads: () => lossReads, restart: (hex) => make(members.find((p) => p.hex === hex)), dbs, startHex: start.hex };
}

test('eight panel members build one table, read each other\'s signatures, and the release goes out with exactly t of each', async () => {
  const w = world();
  for (const p of w.members) await w.runs.get(p.hex).pass();
  for (const p of w.members) await w.runs.get(p.hex).pass();
  const tables = w.members.map((p) => w.runs.get(p.hex).served(startHex).release.table);
  assert.equal(new Set(tables).size, 1, 'every signer\'s table is byte-equal');
  assert.ok(w.sent.length >= 1, 'a release was sent');
  const tx = parseTransaction(fromHex(w.sent[0].hex));
  assert.equal(new Set(w.sent.map((s) => toHex(parseTransaction(fromHex(s.hex)).txid))).size, 1, 'whoever sends it, one txid');
  const t = decodeSlashPayoutTable(fromHex(tables[0]));
  assert.equal(toHex(arbitrationCommitmentIn([tx.outputs[0]]).hint), toHex(slashPayoutTableId(t)));
  const digest = holdSpendDigest({ spend: { tx: { version: 2, locktime: 0, inputs: [{ txid: startTxid, vout: 0, sequence: clocks.holdBlocks }], outputs: tx.outputs }, prevouts: [{ value: BOND, script: hold.script }] }, hold, path: 'release' });
  const sorted = (keys) => [...keys].sort((x, y) => (toHex(x) < toHex(y) ? -1 : 1));
  const order = [...sorted(panels.panelA), ...sorted(panels.panelB)];
  const stack = tx.witnesses[0].slice(0, 8).reverse();
  const good = stack.map((s, i) => s.length === 64 && verify(s, digest, order[i]));
  assert.equal(good.slice(0, 4).filter(Boolean).length, 3, 'panel A: exactly 3 good signatures');
  assert.equal(good.slice(4).filter(Boolean).length, 3, 'panel B: exactly 3');
  // THE PLAYER'S CARRIER IS PANEL A'S FIRST, BY ITS SIGNED PEG-IN; THE RESERVES' PARTS GO TO THE FIRST WITH A PEG-IN OF THEIR FEDERATION
  const first = A[0].hex;
  assert.equal(t.outputs[1].script.length, 34);
  assert.equal(toHex(t.outputs[1].script), (await w.runs.get(first).ownPegIn(startHex, fedA, 'players')).script, 'the players\' part to panel A\'s first, by its own signed peg-in');
  assert.equal(toHex(t.outputs[2].script), (await w.runs.get(first).ownPegIn(startHex, fedA, 'reserves')).script, 'and a reserves\' part to another address of it');
  // THE CARRIER PAYS: the loss whole to the player's key, the rest of its claim to the reserve key, kept as a reserve row of kind slash
  await w.runs.get(first).carry();
  const pay = w.paid.find((x) => x.carrier === first && x.list.some((y) => y.key === toHex(refundKeyOf(player.key))));
  assert.ok(pay, 'the carrier paid');
  assert.equal(w.paid.filter((x) => x.carrier === first).length, 3, 'three outputs carried: the players\' part and a reserves\' part in each federation');
  const toPlayer = pay.list.find((x) => x.key === toHex(refundKeyOf(player.key)));
  assert.equal(toPlayer.msat, LOSS, 'each real loss to the player\'s key');
  const toReserve = pay.list.find((x) => x.key === toHex(reserveKey(fedA)));
  assert.equal(toReserve.msat, 400_000_000n - 10_000n - LOSS, 'the rest of the claim, less the payout\'s fee margin, to the reserve key');
  assert.ok(w.kept.some((k) => k.carrier === first && k.row.item === 'slash' && k.row.amountMsat === toReserve.msat), 'a reserve row of kind slash');
  // A SECOND CARRIER PASS PAYS NOTHING TWICE
  const before = w.paid.length;
  await w.runs.get(first).carry();
  assert.equal(w.paid.length, before, 'paid once');
});

/** The table every signer serves for the start after two passes of all eight, and the world they ran in. */
async function releasedIn(how) {
  const w = world(how);
  for (let i = 0; i < 2; i++) for (const p of w.members) await w.runs.get(p.hex).pass();
  const tables = w.members.map((p) => (w.runs.get(p.hex).served(startHex).release || {}).table);
  return { w, tables };
}

test('kanban #7215: a start mined with its coin mostly paid back to the filer repays the fee it paid, not the coin', async () => {
  const outputs = [...startTx.outputs, { value: 899_300n, script: feeCoin.script }];
  const raw = serializeSpend({ ...startTx, outputs, witnesses: parseTransaction(startRaw).witnesses }), txid = parseTransaction(raw).txid;
  const startGiven = { raw, txid, hex: toHex([...txid].reverse()) };
  const w = world({ startGiven, coinSats: 900_000n });
  for (let i = 0; i < 2; i++) for (const p of w.members) await w.runs.get(p.hex).pass();
  const release = w.runs.get(w.members[0].hex).served(startGiven.hex).release;
  assert.ok(release && release.table, 'the release is built');
  const paid = decodeSlashPayoutTable(fromHex(release.table)).outputs.filter((o) => o.pays === 'filer').map((o) => o.value);
  assert.deepEqual(paid, [700n], 'the filer gets back the 700 sat its start paid the miner');
});

test('kanban #7215: a filer whose repayment no Bitcoin node relays (not P2TR, or under 330 sat) is repaid nothing, and the release has no output to it', async () => {
  const filerOutputs = async (how) => {
    const w = world(how);
    for (let i = 0; i < 2; i++) for (const p of w.members) await w.runs.get(p.hex).pass();
    const release = w.runs.get(w.members[0].hex).served(w.startHex).release;
    assert.ok(release && release.table, 'the release is built');
    assert.ok(w.sent.length, 'and sent');
    return decodeSlashPayoutTable(fromHex(release.table)).outputs.filter((o) => o.pays === 'filer').map((o) => o.value);
  };
  assert.deepEqual(await filerOutputs({ coinSats: 330n }), [330n], 'a P2TR coin of 330 sat is repaid');
  assert.deepEqual(await filerOutputs({ coinSats: 1n }), [], 'a 1 sat coin is under dust');
  assert.deepEqual(await filerOutputs({ coinSats: 329n }), [], 'a 329 sat coin is under dust');
  assert.deepEqual(await filerOutputs({ coinScript: fromHex('51') }), [], 'OP_TRUE is no standard output');
  assert.deepEqual(await filerOutputs({ coinScript: fromHex(`0020${'73'.repeat(32)}`) }), [], 'a P2WSH coin is not P2TR');
});

test('#7187, the second half: a node that steps out after its start and stays out is released all the same, by the very table its signers build with the node in the census', async () => {
  const stays = await releasedIn({}), out = await releasedIn({ steppedOut: true });
  assert.ok(stays.tables[0]);
  assert.deepEqual(out.tables, stays.tables, 'every signer, byte for byte the table of a node that stayed');
  assert.ok(out.w.sent.length >= 1, 'and the release goes out');
  assert.equal(new Set([...out.w.sent, ...stays.w.sent].map((x) => toHex(parseTransaction(fromHex(x.hex)).txid))).size, 1, 'one transaction, whoever sends it, and the one of a node that stayed');
});

test('#7761: a slash that has started goes out by the same table, whatever seatings its guilty certify after the start and whoever holds them', async () => {
  const drawn = Array.from({ length: 9 }, (_, i) => person(i + 70).key), sat = drawn.slice(0, 7), signed = new Set(sat.slice(2)), own = sat.slice(0, 5), plain = await releasedIn({});
  const over = (seats) => ({ slashed: seats.filter((k) => signed.has(k)).length >= 5, why: 'five of them signed' });
  for (const [name, certificates] of [['after the first', () => [sat, own]], ['before it', () => [own, sat]], ['at half of the signers', (hex) => (B.some((p) => p.hex === hex) ? [sat, own] : [sat])],
    ['one without the accused', () => [sat, sat.slice(1)]], ['of three of them and the two who never sat', () => [sat, [...sat.slice(0, 3), ...drawn.slice(7)]]]]) {
    const judgeOf = (hex) => async () => { const v = byWhoSat({ over, drawn, accused: sat[0], seatings: () => certificates(hex) }); return { verdict: v.slashed, why: v.why, held: { offence: 'X' } }; };
    const { w, tables } = await releasedIn({ judgeOf });
    assert.deepEqual(tables, plain.tables, name);
    assert.ok(w.sent.length >= 1, `${name}: the release goes out`);
  }
});

test('#7761: a panel member asks its judge about a slash that has started: with the height of its start', async () => {
  const asked = new Set(), plain = await releasedIn({});
  const { w, tables } = await releasedIn({ judgeOf: () => async (_bytes, at) => { asked.add(at?.startHeight); return at?.startHeight ? { verdict: true, held: { offence: 'X' } } : { verdict: undefined, why: 'no certificate here' }; } });
  assert.deepEqual([tables, [...asked].map((h) => typeof h)], [plain.tables, ['number']]);
  assert.ok(w.sent.length >= 1);
});

test('a fee coin this seat cannot read by itself: off the start\'s own block the same table byte for byte, and with neither read no table and no signature, said once', async () => {
  const indexed = await releasedIn({}), off = await releasedIn({ feeCoinRead: false, prevoutsOf: true });
  assert.deepEqual(off.tables, indexed.tables, 'the fee rate off the block\'s record of what the start spent is the one off the coin\'s transaction');
  assert.ok(off.w.sent.length >= 1);
  const logs = [], none = await releasedIn({ feeCoinRead: false, prevoutsOf: async () => { throw new Error('no previous outputs'); }, logs });
  assert.deepEqual([none.tables.filter(Boolean), none.w.sent], [[], []], 'no table is built on a fee rate this seat has not read');
  for (const p of none.w.members) assert.deepEqual({ ...none.w.dbs.get(p.hex).prepare('SELECT height, round_id, rate FROM slash_holds WHERE start = ?').get(startHex) }, { height: START_HEIGHT, round_id: toHex(roundId), rate: null }, 'the start has its row, of its round');
  assert.equal(logs.filter((l) => /cannot read what its fee input spent/.test(l)).length, none.w.members.length, 'each seat says it once');
});

test('#1129: a signer that has not read a standing federation\'s reserve key signs no table without its reserves\' row, and signs the full one once it has', async () => {
  // fedB's guardian seats stand (reservePending) but its key is not read yet: before #1129 every member built and signed a table with fedA's reserves' part alone
  let known = false;
  const view = async () => federations.map((f) => (f.federation === fedB && !known ? { ...f, reserveKey: null, reservePending: true } : f));
  const w = world({ federationsOf: view });
  const said = [];
  for (const p of w.members) said.push(...(await w.runs.get(p.hex).pass()));
  assert.equal(w.sent.length, 0, 'nothing sent');
  assert.ok(w.members.every((p) => !w.runs.get(p.hex).served(startHex).release), 'no member keeps or signs a table');
  assert.ok(said.some((r) => r.path === 'release' && new RegExp(`reserve key of federation ${fedB.slice(0, 16)} is not read here yet`).test(r.why)), 'the wait names the federation');
  // A FEDERATION WITH NO GUARDIAN SEATS (no key, not pending) takes no part and holds nothing up
  const none = world({ federationsOf: async () => federations.map((f) => (f.federation === fedB ? { ...f, reserveKey: null, reservePending: false } : f)) });
  for (const p of none.members) await none.runs.get(p.hex).pass();
  for (const p of none.members) await none.runs.get(p.hex).pass();
  assert.ok(none.sent.length >= 1, 'released without that federation');
  // THE KEY READ: the table every member builds has both reserves' rows
  known = true;
  for (const p of w.members) await w.runs.get(p.hex).pass();
  for (const p of w.members) await w.runs.get(p.hex).pass();
  const tables = w.members.map((p) => w.runs.get(p.hex).served(startHex).release.table);
  assert.equal(new Set(tables).size, 1, 'byte-equal at every member');
  assert.deepEqual(decodeSlashPayoutTable(fromHex(tables[0])).reserves.map((r) => toHex(r.federationId)), [fedA, fedB], 'a reserves\' row for each federation');
  assert.ok(w.sent.length >= 1, 'and the release goes out');
});

test('a member that cannot read the losses signs nothing, and a peg-in not signed by its node is not a carrier', async () => {
  const w = world({ lossesOk: false });
  for (const p of w.members) await w.runs.get(p.hex).pass();
  assert.equal(w.sent.length, 0);
  assert.ok(w.members.every((p) => !w.runs.get(p.hex).served(startHex).release));
  const peg = await w.runs.get(A[0].hex).ownPegIn(startHex, fedA);
  const id = carrierPegInId({ networkId: NETWORK_ID_REGTEST, start: { txid: startTxid, vout: 0 }, federationId: fromHex(fedA), use: 'players', script: fromHex(peg.script) });
  assert.ok(verify(fromHex(peg.signature), id, A[0].key));
  assert.ok(!verify(fromHex(peg.signature), id, A[1].key));
});

test('#6109: losses that cannot be read hold a slash past the reserve key\'s cap, nothing signed; it goes out once enough signers read them', async () => {
  let height = START_HEIGHT + 1;
  const reads = new Set(), w = world({ tip: () => height, lossesOk: (k) => reads.has(k) });
  const passAll = async () => { const said = []; for (const p of w.members) said.push(...(await w.runs.get(p.hex).pass())); return said; };
  const proposals = () => w.members.filter((p) => w.runs.get(p.hex).served(startHex).release).length;
  for (const at of [START_HEIGHT + 1, START_HEIGHT + clocks.fallbackBlocks / 4, START_HEIGHT + clocks.fallbackBlocks - 2]) {
    height = at;
    assert.ok((await passAll()).some((r) => r.path === 'release' && r.why === 'the losses cannot be read yet: no seat answers'), `at ${at} the wait says why`);
    assert.equal(proposals() + w.sent.length, 0, `at ${at} nothing is signed`);
  }
  for (const p of [...A.slice(0, 3), ...B.slice(0, 2)]) reads.add(p.hex);
  await passAll(); await passAll();
  assert.equal(w.sent.length, 0, 'two of panel B are too few');
  reads.add(B[2].hex);
  await passAll(); await passAll();
  assert.equal(proposals(), 6, 'the two that still cannot read them sign nothing');
  assert.equal(new Set(w.sent.map((s) => toHex(parseTransaction(fromHex(s.hex)).txid))).size, 1, 'one release');
});

// ---- RULED 2026-11-04, kanban #1130: THE PROPOSAL NAMES ITS CARRIERS; A RESERVE KEY'S WAIT HAS A CAP ----
const CARRIER_MARGIN = carrierMarginOf(NETWORK_ID_REGTEST);
const sentTable = (w) => { const tx = parseTransaction(fromHex(w.sent[0].hex)); return toHex(arbitrationCommitmentIn([tx.outputs[0]]).hint); };

test('#1130: signers that read different peg-ins sign the same proposal - the one that names its carriers - and it goes out', async () => {
  // A[0]'s peg-in door answers no one but itself (the 20 s timeout of the #972 run): before #1130 every other signer built a table without A[0], A[0] one with it
  const w = world({ cut: (from, to, path) => path === '/slash-pegin' && to === A[0].hex && from !== A[0].hex });
  await w.runs.get(A[0].hex).pass();
  const proposed = w.runs.get(A[0].hex).served(startHex).release;
  assert.ok(proposed.pegins.some((p) => p.node === A[0].hex && p.use === 'players'), 'A[0]\'s proposal names its own players\' peg-in');
  for (const p of w.members.slice(1)) await w.runs.get(p.hex).pass();
  // B[0] could not read A[0]'s peg-in itself; it checked the one the proposal names and signed the proposal over its own rebuild
  const b0 = w.runs.get(B[0].hex).served(startHex).release;
  assert.ok(b0.proposals.some((p) => p.tableId === proposed.tableId && p.signatures.some((x) => x.node === B[0].hex)), 'B[0] signed A[0]\'s proposal');
  for (const p of w.members) await w.runs.get(p.hex).pass();
  assert.ok(w.sent.length >= 1, 'a release went out');
  const t = decodeSlashPayoutTable(w.runs.get(A[0].hex).tableById(sentTable(w)));
  assert.equal(toHex(t.outputs[1].script), (await w.runs.get(A[0].hex).ownPegIn(startHex, fedA, 'players')).script, 'the players\' part to A[0], panel A\'s first, by the peg-in its proposal named');
  assert.equal(new Set(w.members.map((p) => w.runs.get(p.hex).served(startHex).release.tableId)).size, 1, 'and every member\'s own proposal is that table by now: the peg-ins were handed on');
});

test('#1130: a peg-in signed for another federation or use is refused, and no proposal naming it is signed', async () => {
  // A[1] hands on A[0]'s fedB reserves' address relabelled as its fedA players' peg-in: a carrier's own signed script, for another federation and use
  let forged = null;
  const w = world({ serve: (k, body) => {
    if (k !== A[1].hex || !forged || !body.release) return body;
    const pegins = [...body.release.pegins.filter((p) => !(p.node === A[0].hex && p.use === 'players')), forged];
    return { ...body, pegins, release: { ...body.release, tableId: '77'.repeat(32), pegins, proposals: [] } };
  }, cut: (from, to, path) => path === '/slash-pegin' && to === A[0].hex && from !== A[0].hex });
  const real = await w.runs.get(A[0].hex).ownPegIn(startHex, fedB, 'reserves');
  forged = { node: A[0].hex, federation: fedA, use: 'players', script: real.script, signature: real.signature };
  for (const p of w.members.slice(1)) await w.runs.get(p.hex).pass();
  for (const p of w.members.slice(1)) {
    const s = w.runs.get(p.hex).served(startHex);
    assert.ok(s.pegins.some((x) => x.node === A[2].hex && x.use === 'players'), 'checked peg-ins are held and served');
    assert.ok(!s.pegins.some((x) => x.node === A[0].hex && x.use === 'players'), `${p.hex.slice(0, 8)} took no players' peg-in of A[0]: the one handed on was signed for fedB's reserves`);
    assert.ok(!s.release.proposals.some((x) => x.tableId === '77'.repeat(32)), 'and signed no proposal naming it');
  }
});

test('#1130: a reserve key still unread at the start\'s confirmation + slash_fallback_blocks / 4 (formula #1340) puts the whole reserves\' part in the escrow, from exactly that height', async () => {
  let tip = START_HEIGHT + 1;
  const cap = START_HEIGHT + clocks.fallbackBlocks / 4;
  const w = world({ tip: () => tip, federationsOf: async () => federations.map((f) => (f.federation === fedB ? { ...f, reserveKey: null, reservePending: true } : f)) });
  tip = cap - 1;
  const said = [];
  for (const p of w.members) said.push(...(await w.runs.get(p.hex).pass()));
  assert.equal(w.sent.length, 0, 'one block before the cap it still waits');
  assert.ok(said.some((r) => new RegExp(`not read here yet: no table is built without its reserves' row before height ${cap}`).test(r.why || '')), 'by name, with the cap');
  tip = cap;
  for (const p of w.members) await w.runs.get(p.hex).pass();
  for (const p of w.members) await w.runs.get(p.hex).pass();
  assert.ok(w.sent.length >= 1, 'at the cap the release goes out');
  const tables = w.members.map((p) => w.runs.get(p.hex).served(startHex).release.table);
  assert.equal(new Set(tables).size, 1, 'byte-equal at every member');
  const t = decodeSlashPayoutTable(fromHex(tables[0]));
  assert.deepEqual(t.outputs.map((o) => o.pays), ['filer', 'player_carrier', 'escrow'], 'the filer and the players unchanged, the whole reserves\' part in the escrow - fedA\'s too, whose key was read');
  assert.equal(t.reserves.length, 0);
  assert.equal(t.outputs[1].value * 1000n, LOSS + CARRIER_MARGIN, 'the players\' output is the loss plus the margin, as before the cap');
});

test('#1044: a judged start whose offence no loss rule reads is dropped once - no table built, no losses read, said once - and never retried', async () => {
  const logs = [];
  const w = world({ handles: (held) => held.offence !== 'X', logs, tip: () => START_HEIGHT + clocks.fallbackBlocks + 1 });
  const said = [];
  for (let k = 0; k < 3; k++) for (const p of w.members) said.push(...(await w.runs.get(p.hex).pass()));
  assert.equal(w.lossReads(), 0, 'no build asks for the losses');
  assert.equal(w.sent.length, 0);
  assert.ok(w.members.every((p) => !w.runs.get(p.hex).served(startHex).release && !w.runs.get(p.hex).served(startHex).fallback));
  assert.equal(said.filter((r) => r.dropped).length, w.members.length, 'dropped once at each member, on its first pass');
  assert.equal(logs.filter((l) => /dropped from release and fallback/.test(l)).length, w.members.length, 'one line each');
});

test('#7322 a slash for two results shows no loss, so it waits for no reading of the round and for no earlier slash without a table; one with a loss waits', async () => {
  // an earlier start of the round stands on the chain, its hold unspent: inside the wait for it at NEAR, given up at EARLIER.height (kanban #7530); `lossesOk` false: no seat says how the round
  // settled (it has no entry, or none for the player the proof names)
  const run = async ({ height = NEAR, ...o }) => {
    const bondTxid = 'b7'.repeat(32), w = world({ txOut: async (txid) => (txid === EARLIER.start ? { confirmations: START_HEIGHT + 2 - height } : txid === bondTxid ? null : { confirmations: 1 }), ...o });
    for (const db of w.dbs.values()) { putEarlier(db, false, true, height); db.prepare('UPDATE slash_holds SET bond = ? WHERE start = ?').run(`${bondTxid}:1`, EARLIER.start); }
    const said = [];
    for (let k = 0; k < 2; k++) for (const p of w.members) said.push(...await w.runs.get(p.hex).pass());
    return { ...w, why: said.map((x) => x.why || '').join(' | ') };
  };
  const w = await run({ offence: TWO_RESULTS, lossesOk: false });
  assert.ok(w.sent.length >= 1, `the release goes out: ${w.why}`);
  assert.equal(decodeSlashPayoutTable(fromHex(w.runs.get(A[0].hex).served(startHex).release.table)).entries.length, 0, 'no player is paid by it');
  const unread = await run({ offence: 'X', lossesOk: false, height: EARLIER.height }), earlier = await run({ offence: 'X' });
  assert.equal(unread.sent.length, 0); assert.match(unread.why, /the losses cannot be read yet/);
  assert.equal(earlier.sent.length, 0); assert.match(earlier.why, /an earlier slash of that round is not spent yet/);
});

// ---- kanban #1174: A CARRIER'S PAYOUT, ONCE, WHATEVER STOPS ----
// THE STAKE-LOCK TOOL AS IT IS NOW: `pay` under a key submits one operation per key (the client refuses a second) and answers it again after;
// `pay-sent` reads a key's payout back. `lose` the answers lost (the tool paid, the seat never heard: a crash, a timeout) - one per call
function keyedTool(p, paid, { lose = 0, readBack = true } = {}) {
  const byKey = new Map();
  let lost = lose;
  const out = (txid, list) => ({ txid, payouts: list.map((x, i) => ({ refundPk: x.key, outIdx: i, contractId: `c${i}` })) });
  return {
    payouts: async (list, { key: asked = null } = {}) => {
      const key = readBack ? asked : null;   // a tool from before #1174 takes no key: every pay pays
      if (key && byKey.has(key)) return { ...out(byKey.get(key).txid, list), again: true };
      const txid = `${(paid.length + 1).toString(16).padStart(2, '0')}`.repeat(32);
      paid.push({ carrier: p.hex, list, key });
      if (key) byKey.set(key, { txid });
      if (lost > 0) { lost--; throw new Error('the tool did not answer in 600 s (killed)'); }
      return out(txid, list);
    },
    ...(readBack ? { payoutsSent: async (list, key) => (byKey.has(key) ? { found: true, ...out(byKey.get(key).txid, list) } : { found: false }) }
      : { payoutsSent: async () => { throw new Error('this stake-lock tool cannot read a keyed payout back: no mode pay-sent'); } }),
  };
}

test('kanban #1174: a carrier whose tool paid and whose answer was lost pays nothing twice: the payout is ASKED on disk first, then read back by its key', async () => {
  const facts = {};
  for (const [name, o] of [['lostAnswer', { lose: 1 }], ['oldTool', { lose: 1, readBack: false }]]) {
    const w = world({ portOf: (p, port, paid) => keyedTool(p, paid, o) });
    for (const q of w.members) await w.runs.get(q.hex).pass();
    for (const q of w.members) await w.runs.get(q.hex).pass();
    const first = A[0].hex, run = w.runs.get(first);
    // three passes of the carrier: the first loses one answer
    const passes = [];
    for (let i = 0; i < 3; i++) passes.push((await run.carry()).filter((r) => r.why).map((r) => r.why.replace(/[0-9a-f]{16,}/g, '<id>').slice(0, 240)));
    const mine = w.paid.filter((x) => x.carrier === first);
    const toPlayer = mine.filter((x) => x.list.some((y) => y.key === toHex(refundKeyOf(player.key))));
    const carried = run.served(startHex).carried || [];
    facts[name] = { payoutsMade: mine.length, playerPaidTimes: toPlayer.length, outputsPaid: carried.filter((c) => c.paidTxid).length, outputs: carried.length,
      states: carried.map((c) => (c.pay ? c.pay.step : null)), waits: [...new Set(passes.flat())] };
  }
  console.log('  MEASURED #1174 payOn:', JSON.stringify(facts));
  // three outputs carried (the players' part and a reserves' part in each federation): three payouts, the player paid once
  assert.deepEqual([facts.lostAnswer.payoutsMade, facts.lostAnswer.playerPaidTimes, facts.lostAnswer.outputsPaid], [3, 1, 3], 'a lost answer was paid again');
  assert.deepEqual(facts.lostAnswer.states, ['PAID', 'PAID', 'PAID']);
  // a tool that cannot read a key back: the payout is held, never paid twice, and said
  assert.equal(facts.oldTool.playerPaidTimes, 1, 'an old tool paid the player twice');
  assert.equal(facts.oldTool.payoutsMade, 3);
  assert.ok(facts.oldTool.waits.some((x) => /held, never paid twice/.test(x)), JSON.stringify(facts.oldTool.waits));
});

// ---- kanban #1192: THE RELEASE'S STATE IS ON DISK, AND ONE MEMBER'S DOOR CANNOT MAKE A SEAT BUILD WITHOUT END ----
test('kanban #1192: a member that sent the release and restarts builds, gathers and sends nothing again', async () => {
  const w = world();
  for (const p of w.members) await w.runs.get(p.hex).pass();
  for (const p of w.members) await w.runs.get(p.hex).pass();
  assert.ok(w.sent.length >= 1, 'a release was sent');
  const senders = [...new Set(w.sent.map((s) => s.by))];
  const reads = w.lossReads(), sends = w.sent.length;
  for (const k of senders) { w.restart(k); await w.runs.get(k).pass(); await w.runs.get(k).pass(); }
  const facts = { senders: senders.length, buildsAfterRestart: w.lossReads() - reads, sendsAfterRestart: w.sent.length - sends };
  console.log('  MEASURED #1192 restart after the send:', JSON.stringify(facts));
  assert.deepEqual([facts.buildsAfterRestart, facts.sendsAfterRestart], [0, 0], 'a restarted sender rebuilt or re-sent its release');
  assert.ok(senders.every((k) => w.runs.get(k).served(startHex).release.sent), 'its door says sent');
});

test('kanban #1192: a member stopped while its release was being sent sends the very bytes again after the restart, with no build', async () => {
  let hung = false;
  const w = world({ hang: () => hung });
  for (const p of w.members) await w.runs.get(p.hex).pass();
  const early = w.sent.length;
  // THE SECOND ROUND SENDS; EACH SEND REACHES THE CHAIN AND THE SEAT STOPS BEFORE IT ANSWERS
  hung = true;
  for (const p of w.members) {
    let over = false;
    w.runs.get(p.hex).pass().then(() => { over = true; }, () => { over = true; });
    const stop = Date.now() + 30000;
    while (!over && !w.sent.some((s) => s.by === p.hex) && Date.now() < stop) await new Promise((r) => setTimeout(r, 10));
  }
  const stopped = [...new Set(w.sent.slice(early).map((s) => s.by))];
  assert.ok(stopped.length >= 1);
  const first = new Map(stopped.map((k) => [k, w.sent.slice(early).find((s) => s.by === k).hex]));
  hung = false;
  const reads = w.lossReads(), at = w.sent.length;
  for (const k of stopped) { w.restart(k); await w.runs.get(k).pass(); }
  const again = w.sent.slice(at);
  const facts = { stopped: stopped.length, buildsAfterRestart: w.lossReads() - reads, resent: again.length, sameBytes: again.every((s) => s.hex === first.get(s.by)),
    sent: stopped.map((k) => !!w.runs.get(k).served(startHex).release.sent) };
  console.log('  MEASURED #1192 stop during the send:', JSON.stringify(facts));
  assert.equal(facts.buildsAfterRestart, 0, 'rebuilt instead of sending what was on disk');
  assert.equal(facts.resent, stopped.length);
  assert.equal(facts.sameBytes, true, 'the bytes sent again are the bytes sent before the stop');
  assert.ok(facts.sent.every(Boolean));
});

test('kanban #1192: a member serving many proposals that check makes another seat build at most a few per pass', async () => {
  const bad = A[3];
  const pegOf = (script) => ({ node: bad.hex, federation: fedA, use: 'players', script: toHex(script),
    signature: toHex(schnorr.sign(carrierPegInId({ networkId: NETWORK_ID_REGTEST, start: { txid: startTxid, vout: 0 }, federationId: fromHex(fedA), use: 'players', script }), bad.secret)) });
  // 40 proposals naming a peg-in of its own under 40 scripts, each signed by it (so each checks), and 40 more naming the real peg-ins under made-up table ids
  const extra = (real) => [
    ...Array.from({ length: 40 }, (_, i) => ({ tableId: toHex(taggedHash('ARENA/test/Junk', Uint8Array.of(i))), table: '00',
      pegins: [...real.filter((x) => !(x.node === bad.hex && x.use === 'players')), pegOf(fromHex(`5120${toHex(taggedHash('ARENA/test/BadPeg', Uint8Array.of(i)))}`))], signatures: [] })),
    ...Array.from({ length: 40 }, (_, i) => ({ tableId: toHex(taggedHash('ARENA/test/Junk2', Uint8Array.of(i))), table: '00', pegins: real, signatures: [] }))];
  let on = false;
  const w = world({ serve: (k, body) => { if (on && k === bad.hex && body.release && body.release.pegins) body.release.proposals = [...(body.release.proposals || []), ...extra(body.release.pegins)]; return body; } });
  for (const p of w.members) await w.runs.get(p.hex).pass();
  on = true;
  const victim = B[0].hex;
  const reads = w.lossReads();
  await w.runs.get(victim).pass();
  const builds = w.lossReads() - reads;
  console.log('  MEASURED #1192 one member serving 80 extra proposals:', JSON.stringify({ buildsInOnePass: builds }));
  assert.ok(builds <= 1 + 2 * w.members.length, `${builds} builds in one pass`);
  // AND THE RELEASE STILL GOES OUT
  for (const p of w.members) await w.runs.get(p.hex).pass();
  assert.ok(w.sent.length >= 1, 'the release went out');
});

test('kanban #4940: a carry whose margin write SQLite rolled back logs the real cause, not the failed ROLLBACK', async () => {
  const logs = [];
  const w = world({ logs });
  for (const p of w.members) await w.runs.get(p.hex).pass();
  for (const p of w.members) await w.runs.get(p.hex).pass();
  const first = A[0].hex;
  w.dbs.get(first).exec(`CREATE TRIGGER rb_margin BEFORE INSERT ON slash_margin_owed BEGIN SELECT RAISE(ROLLBACK, 'the real cause'); END`);
  await w.runs.get(first).carry();
  const waits = logs.filter((l) => /\[slash\] carrying .* waits:/.test(l));
  assert.ok(waits.length, 'the carry waits');
  assert.ok(waits.every((l) => /the real cause/.test(l)), waits.join('\n'));
});

// ---- AN EARLIER BOND OF THE ROUND WHOSE TABLE HOLDS A PART (kanban #6134) ----
const EARLIER = { start: 'e1'.repeat(32), height: START_HEIGHT - 60, proofId: b32(0xe2) };
const heldTable = { networkId: NETWORK_ID_REGTEST, roundId, proofId: EARLIER.proofId, bondTxid: b32(0xe3), bondVout: 1, entries: [], reserves: [], marginMsat: 0n, marginOff: 'reserves',
  outputs: [{ value: 990_000n, script: slashEscrowOutput({ ...panels, censusKey: census.key, fallbackBlocks: clocks.fallbackBlocks }, { tweakPoint }).script, pays: 'escrow' }],
  version: 2, counted: [], unsure: [], proofs: [], settled: true, heldSats: 990_000n, holdAll: false };
const heldTableId = toHex(slashPayoutTableId(heldTable));
const closingOutputs = encodeSlashEscrowOutputs({ version: 2, tableId: fromHex(heldTableId), loadHeight: 390, marginMsat: 0n, marginOff: 'reserves', outputs: [{ value: 980_000n, script: scriptOfKey(A[0].hex, fedA), pays: 'player_carrier' }],
  closing: { first: null, offence: b32(0), proofs: [], proven: [], missing: [], entries: [{ entryId: b32(0x31), playerPubkey: player.key, lossMsat: 200_000_000n }] } });
// `height`: the earlier bond's start. NEAR is inside the wait of a later bond (kanban #7530); EARLIER.height is past its end, where an unspent hold counts as nothing
const NEAR = START_HEIGHT - 5;
const putEarlier = (db, confirmed, closed = true, height = EARLIER.height) => {
  db.prepare('INSERT INTO slash_holds (start, height, round_id, proof_id, node, bond, seen_ms, census_key, rate) VALUES (?, ?, ?, ?, ?, ?, 0, ?, 2)').run(EARLIER.start, height, toHex(roundId), toHex(EARLIER.proofId), A[0].hex, 'b:1', census.hex);
  if (!confirmed) return;
  db.prepare('INSERT INTO slash_tables (table_id, bytes) VALUES (?, ?)').run(heldTableId, encodeSlashPayoutTable(heldTable));
  db.prepare("INSERT INTO slash_confirmed (start, path, table_id, txid, height) VALUES (?, 'release', ?, ?, ?)").run(EARLIER.start, heldTableId, 'e4'.repeat(32), EARLIER.height + 2);
  if (closed) db.prepare("INSERT INTO slash_escrow_chain (table_id, seq, start, escrow_in, value, path, outputs, txid, height) VALUES (?, 0, ?, ?, 990000, 'release', ?, ?, ?)").run(heldTableId, EARLIER.start, `${'e4'.repeat(32)}:1`, closingOutputs, 'e5'.repeat(32), START_HEIGHT - 3);
};

test('kanban #6134: a later table pays nothing an earlier bond\'s closing pays: none is built while that is 1 to 5 blocks deep, and at 6 what it paid is taken off', async () => {
  const at = START_HEIGHT + 1; let tip = at;
  const w = world({ tip: () => tip, txOut: async (txid) => ({ confirmations: txid === 'e5'.repeat(32) ? tip - at + 1 : 1 }) });
  for (const db of w.dbs.values()) putEarlier(db, true);
  const seat = w.runs.get(A[0].hex);
  for (; tip < at + 5; tip++) { const said = await seat.pass(); assert.ok(!seat.served(startHex).release, `${tip - at + 1} deep: no table yet (${said.map((r) => r.why).filter(Boolean).join()})`); }
  await seat.pass();
  assert.deepEqual(decodeSlashPayoutTable(fromHex(seat.served(startHex).release.table)).entries.map((e) => [toHex(e.playerPubkey), e.lossMsat]), [[player.hex, 100_000_000n]], '300,000 sat lost, 200,000 paid by the closing');
});

test('kanban #6134: what an earlier bond paid is taken off also once its row has gone and only its table and its closing are kept', async () => {
  const w = world({ tip: () => START_HEIGHT + 10, txOut: async () => ({ confirmations: 1 }) });
  for (const db of w.dbs.values()) {
    putEarlier(db, true);
    db.prepare('INSERT INTO slash_ended (start, height, round_id, proof_id, node) SELECT start, height, round_id, proof_id, node FROM slash_holds WHERE start = ?').run(EARLIER.start);
    db.prepare('DELETE FROM slash_holds WHERE start = ?').run(EARLIER.start);
  }
  const seat = w.runs.get(A[0].hex);
  await seat.pass();
  assert.deepEqual(decodeSlashPayoutTable(fromHex(seat.served(startHex).release.table)).entries.map((e) => e.lossMsat), [100_000_000n]);
});

test('kanban #6134: in a round of 44 no table is built while an earlier hold, spent, may be of that round; one still unspent has paid nobody and holds nothing up', async () => {
  for (const [version, spent, built] of [[44, true, false], [44, false, true], [42, true, true]]) {
    const tip = START_HEIGHT + 1, w = world({ tip: () => tip, rules: { ...contract, protocolVersion: version }, txOut: async (txid) => (txid !== EARLIER.start ? { confirmations: 1 } : spent ? null : { confirmations: tip - EARLIER.height + 1 }) });
    for (const db of w.dbs.values()) {
      putEarlier(db, false);
      db.prepare('UPDATE slash_holds SET round_id = NULL, spent_txid = ?, spent_height = ?, spent_table = ? WHERE start = ?').run(...(spent ? ['e4'.repeat(32), EARLIER.height + 2, 1] : [null, null, null]), EARLIER.start);
    }
    const seat = w.runs.get(A[0].hex), said = await seat.pass();
    assert.equal(!!seat.served(startHex).release, built, `version ${version}, ${spent ? 'spent' : 'unspent'}: ${said.map((r) => r.why).filter(Boolean).join()}`);
  }
});

test('kanban #6134: a carrier that pays on after the slash is over keeps its reserve row all the same', async () => {
  const w = world(), first = A[0].hex, db = w.dbs.get(first);
  for (let i = 0; i < 2; i++) for (const p of w.members) await w.runs.get(p.hex).pass();
  db.exec("INSERT OR IGNORE INTO slash_tables (table_id, bytes) SELECT table_id, tbl FROM slash_spends WHERE path = 'release'");
  db.prepare("INSERT OR IGNORE INTO slash_confirmed (start, path, table_id, txid, height) SELECT start, path, table_id, txid, ? FROM slash_spends WHERE path = 'release'").run(START_HEIGHT + 1);
  db.exec('INSERT INTO slash_ended (start, height, round_id, proof_id, node) SELECT start, height, round_id, proof_id, node FROM slash_holds; DELETE FROM slash_holds');
  await w.runs.get(first).carry();
  assert.ok(w.kept.some((k) => k.carrier === first && k.row.item === 'slash' && toHex(k.row.roundId) === toHex(roundId)));
});

test('kanban #6243: an earlier bond whose start a reorg took back pays nothing: the later table pays the whole loss, and waits for no table of it', async () => {
  const bondTxid = 'b7'.repeat(32); let tip = START_HEIGHT + 1, back = false;
  const w = world({ tip: () => tip, txOut: async (txid) => (txid === EARLIER.start ? (back ? null : { confirmations: tip - NEAR + 1 }) : txid === bondTxid && !back ? null : { confirmations: 1 }) });
  for (const db of w.dbs.values()) { putEarlier(db, false, true, NEAR); db.prepare('UPDATE slash_holds SET bond = ? WHERE start = ?').run(`${bondTxid}:1`, EARLIER.start); }
  const seat = w.runs.get(A[0].hex), db = w.dbs.get(A[0].hex), row = () => db.prepare('SELECT height FROM slash_holds WHERE start = ?').get(EARLIER.start);
  await seat.pass();
  assert.ok(!seat.served(startHex).release, 'its start stands: what it pays is not known yet');
  assert.equal(row().height, NEAR);
  back = true; tip++;
  await seat.pass();
  assert.equal(row(), undefined);
  assert.deepEqual(decodeSlashPayoutTable(fromHex(seat.served(startHex).release.table)).entries.map((e) => e.lossMsat), [LOSS]);
});

test('kanban #6134: while an earlier bond\'s closing is only signed or in the mempool: a bond that started after that close gets no table, one that started before it does, and none past its return height', async () => {
  const T0 = 1_800_000_000, closeAt = (h) => async (x) => (x < h ? T0 + x : T0 + EARLIER.height + SLASH_CLOSE_SEC + x) * 1000;
  for (const [name, close, tip, built] of [['started after the close', START_HEIGHT - 1, START_HEIGHT + 1, false], ['started in the block of the close', START_HEIGHT, START_HEIGHT + 1, true],
    ['before the close', START_HEIGHT + 50, START_HEIGHT + clocks.returnBlocks - 1, true], ['before the close, past its return height', START_HEIGHT + 50, START_HEIGHT + clocks.returnBlocks, false]]) {
    const w = world({ tip: () => tip, txOut: async () => ({ confirmations: 1 }), chainTimeAt: closeAt(close) });
    for (const db of w.dbs.values()) putEarlier(db, true, false);
    const seat = w.runs.get(A[0].hex), said = await seat.pass();
    assert.equal(!!seat.served(startHex).release, built, `${name}: ${said.map((r) => r.why).filter(Boolean).join()}`);
  }
});

test('kanban #6134: version 2 bytes a dishonest seat serves as a table, a proposal or an earlier payment are no payment and are not signed', async () => {
  const bad = A[3], lie = toHex(encodeSlashPayoutTable({ ...heldTable, entries: [{ entryId: b32(0x31), playerPubkey: player.key, lossMsat: LOSS }] })), own = toHex(encodeSlashPayoutTable({ ...heldTable, proofId }));
  let served = 0;
  const w = world({ serve: (k, body) => {
    if (k !== bad.hex) return body;
    served++;
    return { ...body, release: { ...(body.release || {}), tableId: toHex(slashPayoutTableId({ ...heldTable, proofId })), table: own, proposals: [{ tableId: toHex(slashPayoutTableId({ ...heldTable, proofId })), table: own, pegins: [], signatures: [] }] } };
  } });
  const honest = w.members.filter((p) => p !== bad);
  for (let i = 0; i < 2; i++) for (const p of honest) await w.runs.get(p.hex).pass();
  assert.ok(served > 0 && w.sent.length > 0, 'the lie was read and the release went out');
  for (const p of honest) {
    assert.equal(decodeSlashPayoutTable(fromHex(w.runs.get(p.hex).served(startHex).release.table)).version, undefined);
    assert.equal(w.dbs.get(p.hex).prepare('SELECT tbl FROM slash_release_props').all().some((r) => r.tbl[0] === 2), false);
  }
  // AN EARLIER BOND NO SEAT HAS READ: a peer's version 2 table says it paid the whole loss
  let tip = START_HEIGHT + 1;
  const v = world({ tip: () => tip, serve: (k, body) => (k === bad.hex ? { ...body, release: { table: lie } } : body) });
  for (const db of v.dbs.values()) putEarlier(db, false, true, NEAR);
  await v.runs.get(A[0].hex).pass();
  assert.ok(!v.runs.get(A[0].hex).served(startHex).release, 'what the earlier bond paid is not known: a wait, not a table without the player');
  // ... and once that bond is given up it counts as nothing, whatever a peer says of it (kanban #7530)
  tip = NEAR + clocks.fallbackBlocks + 6;
  await v.runs.get(A[0].hex).pass();
  assert.deepEqual(decodeSlashPayoutTable(fromHex(v.runs.get(A[0].hex).served(startHex).release.table)).entries.map((e) => e.lossMsat), [LOSS]);
});

test('kanban #6134: a member of a panel gathers a release from the others\' signatures, shows it to nobody and sends it: every honest member reads the table it signed', async () => {
  const bad = A[3], down = A[2], honest = [...A, ...B].filter((p) => p !== bad && p !== down);
  let mined = null, collecting = false, evil = null;
  const only = (body, change) => ({ ...body, release: { ...body.release, ...change, proposals: (body.release.proposals || []).filter((q) => q.tableId === evil).map((q) => ({ ...q, ...(collecting ? { pegins: [] } : {}), signatures: q.signatures.filter((x) => x.node !== bad.hex) })) } });
  let alone = false;
  const w = world({
    cut: (from, to, path) => alone || from === down.hex || to === down.hex || (from === bad.hex && path === '/slash-pegin'),   // its table names its own peg-in alone, so no other member's is the same
    serve: (k, body) => (k === bad.hex ? (mined || !body.release ? {} : only(body, { own: null, signatures: [] })) : collecting && body.release ? { node: body.node, start: body.start, release: only(body, { pegins: [] }).release } : body),
    txOut: async (txid, vout) => {
      if (txid === startHex && vout === 0) return mined ? null : { confirmations: 1 };
      return mined && txid === toHex([...mined.txid].reverse()) && mined.outputs[vout] ? { sats: mined.outputs[vout].value, script: toHex(mined.outputs[vout].script), confirmations: 7 } : null;
    },
  });
  await w.runs.get(bad.hex).pass();
  evil = w.runs.get(bad.hex).served(startHex).release.tableId;
  for (let i = 0; i < 3; i++) for (const p of honest) await w.runs.get(p.hex).pass();
  assert.equal(w.sent.length, 0, 'two of panel A among them: none goes out');
  collecting = true; await w.runs.get(bad.hex).pass(); collecting = false;
  mined = parseTransaction(fromHex(w.sent.find((s) => s.by === bad.hex).hex));
  assert.ok(honest.every((p) => w.runs.get(p.hex).served(startHex).release.tableId !== evil), 'each has a table of its own');
  w.dbs.get(honest[1].hex).exec('DELETE FROM slash_release_props');
  const read = [await w.runs.get(honest[1].hex).confirmedOf(startHex)];   // it signed none: the others show it
  alone = true; read.push(await w.runs.get(honest[0].hex).confirmedOf(startHex)); alone = false;   // nobody answers: it signed that one
  for (const p of honest.slice(2)) read.push(await w.runs.get(p.hex).confirmedOf(startHex));
  assert.deepEqual(read.map((t) => t && t.tableId), honest.map(() => evil));
  assert.deepEqual(w.runs.get(honest[0].hex).served(startHex).release.proposals, [], 'once it is kept, the others are served no more');
});

test('kanban #6134: the table a block has for an earlier bond is asked of the 40th stranger of the census too, 32 a pass, by a seat that neither built nor signed it (kanban #7530)', async () => {
  const mined = earlierSpend(earlierTable(200_000_000n));
  let asks = 0;
  const strangers = new Map(Array.from({ length: 40 }, (_, i) => [person(100 + i).hex, () => { asks++; return i === 39 ? { release: { table: toHex(mined.bytes) } } : {}; }]));
  let tip = START_HEIGHT + 1;
  const w = world({ strangers, tip: () => tip, txOut: async (t, v) => (t === EARLIER.start ? null : t === mined.txid ? (v === 1 ? { sats: 990_000n, script: toHex(mined.table.outputs[0].script), confirmations: 1 } : null) : { confirmations: 1 }) });
  for (const db of w.dbs.values()) putRebuilt(db, { own: null, signed: null });
  const seat = w.runs.get(A[0].hex);
  await seat.pass();
  assert.ok(asks > 0 && asks <= 32 && !seat.served(startHex).release, `${asks} asked, no table yet`);
  tip++;
  await seat.pass();
  assert.deepEqual(decodeSlashPayoutTable(fromHex(seat.served(startHex).release.table)).entries.map((e) => e.lossMsat), [100_000_000n], '300,000 sat lost, 200,000 paid before');
});

test('kanban #6134: a version 2 table of an earlier bond counts as paid once it is 6 deep, and no later table is built before', async () => {
  const at = START_HEIGHT + 1, value = 990_000n, script = scriptOfKey(A[0].hex, fedA), holdScript = fromHex(`5120${'e7'.repeat(32)}`);
  const table = { ...heldTable, entries: [{ entryId: b32(0x31), playerPubkey: player.key, lossMsat: 200_000_000n }], outputs: [{ value, script, pays: 'player_carrier' }], heldSats: 0n }, tableId = slashPayoutTableId(table);
  const spend = holdSlashSpend({ path: 'release', hold: { txid: fromHex(EARLIER.start).reverse(), vout: 0, value: BOND, script: holdScript }, proofId: EARLIER.proofId, slashHeight: EARLIER.height, table, tableId, clocks });
  const txid = toHex([...parseTransaction(serializeSpend({ ...spend.tx, witnesses: [[new Uint8Array(64)]] })).txid].reverse());
  let tip = at;
  const w = world({ tip: () => tip, txOut: async (t, v) => (t === txid ? (v === 1 ? { sats: value, script: toHex(script), confirmations: tip - at + 1 } : null) : t === EARLIER.start ? null : { confirmations: 1 }) });
  for (const db of w.dbs.values()) {
    putEarlier(db, false);
    db.prepare('UPDATE slash_holds SET hold_script = ?, hold_value = ?, slash_height = ? WHERE start = ?').run(holdScript, Number(BOND), EARLIER.height, EARLIER.start);
    db.prepare("INSERT INTO slash_spends (start, path, table_id, tbl, txid, fee, made_ms) VALUES (?, 'release', ?, ?, ?, 0, 0)").run(EARLIER.start, toHex(tableId), encodeSlashPayoutTable(table), txid);
  }
  const seat = w.runs.get(A[0].hex);
  for (; tip < at + 5; tip++) { await seat.pass(); assert.ok(!seat.served(startHex).release, `${tip - at + 1} deep`); }
  await seat.pass();
  assert.deepEqual(decodeSlashPayoutTable(fromHex(seat.served(startHex).release.table)).entries.map((e) => e.lossMsat), [100_000_000n]);
});

/** A release whose first carrier had nothing to pay on the two reserves' outputs (no reserve key read there yet), carried to its end; then the key is read. */
async function emptyCarry() {
  let known = false;
  const w = world({ keyOf: (fid) => (known ? reserveKey(fid) : null) });
  for (const q of w.members) await w.runs.get(q.hex).pass();
  for (const q of w.members) await w.runs.get(q.hex).pass();
  const first = A[0].hex, run = w.runs.get(first), db = w.dbs.get(first);
  await run.carry();
  known = true;
  const empty = () => (run.served(startHex).carried || []).filter((c) => !(c.players || []).length);
  assert.equal(empty().length, 2, 'both reserves\' outputs carried with nothing to pay');
  return { w, run, db, empty };
}

test('#5183 a carried output with nothing to pay records completion without a transaction id, and is not paid once there is something to pay it to', async () => {
  const { w, run, empty } = await emptyCarry();
  const rows = empty();
  for (const row of rows) {
    assert.equal(row.paidTxid, null);
    assert.equal(row.paidNothing, true);
  }
  const before = w.paid.length;
  assert.deepEqual(await run.carry(), []);
  assert.equal(w.paid.length, before, 'nothing paid');
  assert.deepEqual(empty(), rows);
});

test('#5183 a carried output an older version kept with the word "nothing" is shown the new way, left as it is and never paid', async () => {
  const { w, run, db, empty } = await emptyCarry();
  const stored = () => db.prepare('SELECT start, path, out_index, state FROM slash_carried ORDER BY start, path, out_index').all();
  for (const row of stored()) {
    const { paidNothing, ...state } = JSON.parse(row.state);
    if (!state.players) db.prepare('UPDATE slash_carried SET state = ? WHERE start = ? AND path = ? AND out_index = ?').run(JSON.stringify({ ...state, paidTxid: 'nothing' }), row.start, row.path, row.out_index);
  }
  const older = stored(), before = w.paid.length;
  assert.equal(older.filter((r) => JSON.parse(r.state).paidTxid === 'nothing').length, 2);
  assert.deepEqual(await run.carry(), []);
  assert.equal(w.paid.length, before, 'an old row is not paid');
  assert.deepEqual(stored(), older);
  for (const row of empty()) {
    assert.equal(row.paidTxid, null);
    assert.equal(row.paidNothing, true);
  }
});

test('#5183 a seat that goes back to an older version finds an empty payout finished: its row still holds the word that version skips', async () => {
  const { db, empty } = await emptyCarry();
  assert.equal(empty().length, 2);
  const states = db.prepare('SELECT state FROM slash_carried').all().map((r) => JSON.parse(r.state)).filter((s) => s.paidNothing);
  assert.deepEqual(states.map((s) => s.paidTxid), ['nothing', 'nothing']);   // the older carry() skips a row whose paidTxid is set
});

// ---- ONE BOND OF A ROUND AFTER THE OTHER (RULED 2026-12-26, kanban #7530) ----
// The earlier bond's table as it was signed and sent pays the player nothing (the losses were not in yet); this seat has built it again since, and its own row pays 200,000 sat.
// ---- WHAT AN EARLIER BOND PAID IS WHAT SPENT ITS HOLD, AS THIS SEAT'S OWN NODE SEES IT (kanban #7530) ----
// The earlier bond's table as it was signed and sent pays the player nothing (the losses were not in yet); this seat has built it again since, and its own row pays 200,000 sat.
const earlierHoldScript = fromHex(`5120${'e7'.repeat(32)}`);
const earlierTable = (lossMsat) => ({ networkId: NETWORK_ID_REGTEST, roundId, proofId: EARLIER.proofId, bondTxid: b32(0xe3), bondVout: 1, entries: lossMsat ? [{ entryId: b32(0x31), playerPubkey: player.key, lossMsat }] : [],
  reserves: [], marginMsat: 0n, marginOff: 'reserves', outputs: [{ value: 990_000n, script: scriptOfKey(A[0].hex, fedA), pays: 'player_carrier' }] });
const earlierSpend = (table, path = 'release') => {
  const spend = holdSlashSpend({ path, hold: { txid: fromHex(EARLIER.start).reverse(), vout: 0, value: BOND, script: earlierHoldScript }, proofId: EARLIER.proofId, slashHeight: EARLIER.height, table, tableId: slashPayoutTableId(table), clocks });
  const raw = serializeSpend({ ...spend.tx, witnesses: [[new Uint8Array(64)]] });
  return { table, tableId: toHex(slashPayoutTableId(table)), bytes: encodeSlashPayoutTable(table), raw, txid: toHex([...parseTransaction(raw).txid].reverse()) };
};
const SENT = earlierSpend(earlierTable(0n)), REBUILT = earlierSpend(earlierTable(200_000_000n));
/** The earlier bond in a seat's store: its own row is `own`, and it signed `signed` (one table, or several in that order) for another member. */
const putRebuilt = (db, { own = REBUILT, signed = SENT, height = EARLIER.height } = {}) => {
  putEarlier(db, false, true, height);
  db.prepare('UPDATE slash_holds SET hold_script = ?, hold_value = ?, slash_height = ? WHERE start = ?').run(earlierHoldScript, Number(BOND), EARLIER.height, EARLIER.start);
  if (own) db.prepare("INSERT INTO slash_spends (start, path, table_id, tbl, txid, fee, made_ms) VALUES (?, 'release', ?, ?, ?, 0, 0)").run(EARLIER.start, own.tableId, own.bytes, own.txid);
  for (const [i, t] of [signed].flat().filter(Boolean).entries()) db.prepare("INSERT INTO slash_release_props (start, table_id, tbl, pegins, signature, made_ms) VALUES (?, ?, ?, '[]', ?, ?)").run(EARLIER.start, t.tableId, t.bytes, new Uint8Array(64), i);
};
const paysThePlayer = (seat) => { const r = seat.served(startHex).release; return r ? decodeSlashPayoutTable(fromHex(r.table)).entries.map((e) => e.lossMsat) : null; };
/** The chain as a seat's node reads it: the earlier hold unspent, or `gone`; `mined` blocks deep by the table `by`. */
const earlierOut = (state, by = SENT) => async (t, v) => (t === EARLIER.start ? (state.gone ? null : { confirmations: 1 }) : t === SENT.txid || t === REBUILT.txid ? (t === by.txid && state.mined && v === 1 ? { sats: 990_000n, script: toHex(by.table.outputs[0].script), confirmations: state.mined } : null) : { confirmations: 1 });

const WAITS = new RegExp(`an earlier slash of that round is not spent yet: this table waits for it until height ${NEAR + clocks.fallbackBlocks + 6}`);

test('kanban #7530: while an earlier bond of the round is unspent the later one gets no table, whatever this seat built or signed for the earlier and whatever is on its way, and the losses are not read', async () => {
  const same = earlierSpend({ ...earlierTable(200_000_000n), outputs: [{ value: 980_000n, script: scriptOfKey(A[0].hex, fedA), pays: 'player_carrier' }] });
  // its own build alone; a signed table that pays the same; one that pays nothing; one that pays half; and with a spend of the hold in its own node's mempool, its own or the signed one
  for (const [signed, held] of [[null], [same], [SENT], [earlierSpend(earlierTable(100_000_000n))], [[same, SENT]], [SENT, new Map([[SENT.txid, SENT.raw]])], [SENT, new Map([[REBUILT.txid, REBUILT.raw]])]]) {
    const w = world({ txOut: earlierOut({}), held });
    for (const db of w.dbs.values()) putRebuilt(db, { signed, height: NEAR });
    const seat = w.runs.get(A[0].hex), db = w.dbs.get(A[0].hex), said = await seat.pass();
    assert.equal(paysThePlayer(seat), null, 'no table');
    assert.match(said.map((r) => r.why).join(), WAITS);
    assert.equal(w.lossReads(), 0, 'a bond that waits costs no reading of the round');
    assert.equal(db.prepare('SELECT count(*) AS n FROM slash_spends WHERE start = ?').get(startHex).n + db.prepare('SELECT count(*) AS n FROM slash_release_props WHERE start = ?').get(startHex).n, 0, 'nothing built, nothing signed');
    assert.equal(db.prepare('SELECT count(*) AS n FROM slash_confirmed').get().n, 0, 'what is only in the mempool is not kept as confirmed');
  }
});

test('kanban #7530: a peer offers the later bond\'s table with signatures while the earlier is unspent: this seat signs none of it', async () => {
  // the table three members of an older tree built early, on their own guess of the earlier bond; each serves it as its proposal
  const early = world({});
  for (const p of early.members) await early.runs.get(p.hex).pass();
  const offer = JSON.parse(JSON.stringify(early.runs.get(A[1].hex).served(startHex).release));
  assert.ok(offer.proposals.length > 0 && offer.signatures.length > 0, 'a table with signatures');
  const w = world({ txOut: earlierOut({}), serve: (k, body) => ([A[1].hex, A[2].hex, A[3].hex].includes(k) ? { ...body, release: offer } : body) });
  for (const db of w.dbs.values()) putRebuilt(db, { signed: null, height: NEAR });
  for (let i = 0; i < 2; i++) for (const p of [A[0], ...B]) await w.runs.get(p.hex).pass();
  for (const p of [A[0], ...B]) {
    const db = w.dbs.get(p.hex);
    assert.equal(db.prepare('SELECT count(*) AS n FROM slash_release_props WHERE start = ?').get(startHex).n, 0, 'no proposal signed');
    assert.equal(w.runs.get(p.hex).served(startHex).release, undefined);
  }
  assert.equal(w.sent.length, 0);
});

test('kanban #7530: the table a block has for the earlier bond counts, one block deep, at a seat that built another, at one that signed it and at one that did neither', async () => {
  for (const [name, own, signed] of [['built another', REBUILT, SENT], ['built it', SENT, null], ['signed it', null, SENT]]) {
    const w = world({ txOut: earlierOut({ gone: true, mined: 1 }) });
    for (const db of w.dbs.values()) putRebuilt(db, { own, signed, height: NEAR });
    await w.runs.get(A[0].hex).pass();
    assert.deepEqual(paysThePlayer(w.runs.get(A[0].hex)), [LOSS], `${name}: the block has the table that pays nothing, and this bond pays the whole loss`);
  }
  // the block has the table that pays 200,000 sat, and this seat signed the one that pays nothing: 100,000 are left for this bond
  const paid = world({ txOut: earlierOut({ gone: true, mined: 1 }, REBUILT) });
  for (const db of paid.dbs.values()) putRebuilt(db, { own: null, signed: [SENT, REBUILT], height: NEAR });
  await paid.runs.get(A[0].hex).pass();
  assert.deepEqual(paysThePlayer(paid.runs.get(A[0].hex)), [100_000_000n]);
  // neither built nor signed, and no row of its own: a peer's door names the table, and the chain says it is the one
  const w = world({ txOut: earlierOut({ gone: true, mined: 1 }) });
  for (const [k, db] of w.dbs) putRebuilt(db, k === A[0].hex ? { own: null, signed: null, height: NEAR } : { own: SENT, signed: null, height: NEAR });
  await w.runs.get(A[0].hex).pass();
  assert.deepEqual(paysThePlayer(w.runs.get(A[0].hex)), [LOSS]);
});

test('kanban #7530: the wait ends bond by bond: an earlier bond still unspent 6 blocks after its fallback opened counts as nothing, the next 6 later, and what does not fit before the return together at the last step', async () => {
  // clocks with five steps before the return (36 blocks between the fallback and the return); seven earlier bonds of the round, started at one height, none of them ever spent
  const five = { holdBlocks: 1, returnBlocks: 108, fallbackBlocks: 72 }, at = START_HEIGHT - 10, open = at + five.fallbackBlocks;
  const starts = Array.from({ length: 7 }, (_, i) => toHex(b32(0xd0 + i)));
  let tip = START_HEIGHT + 1;
  const w = world({ clocksOf: five, tip: () => tip, txOut: async (t) => ({ confirmations: tip - (starts.includes(t) ? at : START_HEIGHT) + 1 }) });
  const seat = w.runs.get(A[0].hex), db = w.dbs.get(A[0].hex);
  // proof order is the order: the seventh by proof id is put first
  for (const [i, start] of [...starts.entries()].reverse()) db.prepare('INSERT INTO slash_holds (start, height, round_id, proof_id, node, bond, seen_ms, census_key, rate) VALUES (?, ?, ?, ?, ?, ?, 0, ?, 2)').run(start, at, toHex(roundId), toHex(b32(0x10 + i)), A[0].hex, `b:${i}`, census.hex);
  const paysNow = () => { const r = seat.served(w.startHex).release; return r ? decodeSlashPayoutTable(fromHex(r.table)).entries.map((e) => e.lossMsat) : null; };
  const until = async (height) => { tip = height; const said = await seat.pass(); return [paysNow(), (/until height (\d+)/.exec(said.map((r) => r.why).join()) || [])[1]]; };
  assert.deepEqual(await until(START_HEIGHT + 1), [null, String(open + 6)]);
  assert.deepEqual(await until(open + 5), [null, String(open + 6)], 'one block before the first is given up');
  for (const step of [1, 2, 3, 4]) assert.deepEqual(await until(open + 6 * step), [null, String(open + 6 * (step + 1))], `bond ${step} is given up, the table waits for bond ${step + 1}`);
  assert.deepEqual(await until(open + 29), [null, String(open + 30)]);
  assert.equal(w.lossReads(), 0, 'and in all that time the losses were not read once');
  assert.deepEqual(await until(open + 30), [[LOSS], undefined], 'the fifth, sixth and seventh are given up together, 6 blocks before the return: the table pays the whole loss');
});

test('kanban #7530: one order for every seat and offence: at one height the lower proof is earlier, and of one proof\'s bonds the lower node key', async () => {
  const mine = toHex(proofId), lower = (hex) => `00${hex.slice(2)}`, higher = (hex) => `ff${hex.slice(2)}`;
  // [the other bond's proof, its node, whether this bond waits for it]
  for (const [proof, node, earlier] of [[lower(mine), higher(accused.hex), true], [higher(mine), lower(accused.hex), false], [mine, lower(accused.hex), true], [mine, higher(accused.hex), false]]) {
    const tip = START_HEIGHT + 1, w = world({ tip: () => tip, txOut: async () => ({ confirmations: 2 }) });
    const seat = w.runs.get(A[0].hex);
    w.dbs.get(A[0].hex).prepare('INSERT INTO slash_holds (start, height, round_id, proof_id, node, bond, seen_ms, census_key, rate) VALUES (?, ?, ?, ?, ?, ?, 0, ?, 2)').run('d1'.repeat(32), START_HEIGHT, toHex(roundId), proof, node, 'b:1', census.hex);
    const said = await seat.pass();
    assert.equal(paysThePlayer(seat) === null, earlier, `proof ${proof.slice(0, 2)}, node ${node.slice(0, 2)}: ${said.map((r) => r.why).join()}`);
  }
});

test('kanban #7530: an earlier bond given up is filed later: both pay, and the test shows what that costs', async () => {
  let tip = NEAR + clocks.fallbackBlocks + 5; const state = {};
  const w = world({ tip: () => tip, txOut: earlierOut(state, REBUILT) });
  for (const db of w.dbs.values()) putRebuilt(db, { height: NEAR });
  const seat = w.runs.get(A[0].hex);
  assert.match((await seat.pass()).map((r) => r.why).join(), WAITS);
  tip++;
  await seat.pass();
  assert.deepEqual(paysThePlayer(seat), [LOSS], 'given up: the later bond pays the whole loss of 300,000 sat');
  // the earlier bond's table goes into a block after all, with the 200,000 sat every seat built for it
  Object.assign(state, { gone: true, mined: 1 }); tip++;
  const earlier = (await seat.confirmedOf(EARLIER.start)).table.entries.map((e) => e.lossMsat);
  assert.deepEqual([earlier, paysThePlayer(seat)], [[200_000_000n], [LOSS]], 'THE COST: 500,000 sat for a loss of 300,000, 200,000 too many, out of the later bond');
});

test('kanban #7530: a replaced tip names another table for the earlier bond: a later table not yet sent is built again from it; one that is sent stands', async () => {
  const state = { gone: true, mined: 1 }; let tip = START_HEIGHT + 1, by = SENT;
  const w = world({ tip: () => tip, txOut: (t, v) => earlierOut(state, by)(t, v) });
  for (const db of w.dbs.values()) putRebuilt(db, { own: REBUILT, signed: SENT, height: NEAR });
  const seat = w.runs.get(A[0].hex);
  await seat.pass();
  assert.deepEqual(paysThePlayer(seat), [LOSS], 'the block has the table that pays nothing');
  // another tip, one block higher: the earlier hold was spent by the table that pays 200,000 sat
  by = REBUILT; tip++;
  await seat.pass();
  assert.deepEqual(paysThePlayer(seat), [100_000_000n], 'built again from the block of the new tip');
  assert.equal(w.dbs.get(A[0].hex).prepare('SELECT count(*) AS n FROM slash_confirmed').get().n, 0, 'less than six deep nothing is kept, so the next tip is read again');
  // every member builds on the new tip and the release goes out; the tip is replaced once more, and nobody sends a second spend of the hold
  for (let i = 0; i < 2; i++) for (const p of w.members) await w.runs.get(p.hex).pass();
  const txids = () => [...new Set(w.sent.map((x) => toHex(parseTransaction(fromHex(x.hex)).txid)))];
  const out = txids();
  assert.equal(out.length, 1);
  by = SENT; tip++;
  for (const p of w.members) await w.runs.get(p.hex).pass();
  assert.deepEqual(txids(), out, 'what is sent stands: 100,000 sat, where the new tip would ask for 300,000');
});

test('kanban #7530: an earlier hold that is gone by no table this seat can name is a wait, whatever this seat built for it; one that went back to its owner paid nothing', async () => {
  // gone, and neither its own table nor one it signed is what spent it: no table, where its own row used to count as paid
  for (const signed of [SENT, null]) {
    const w = world({ txOut: earlierOut({ gone: true }) });
    for (const db of w.dbs.values()) putRebuilt(db, { signed });
    const said = await w.runs.get(A[0].hex).pass();
    assert.equal(paysThePlayer(w.runs.get(A[0].hex)), null, 'no table yet');
    assert.match(said.map((r) => r.why).join(), /an earlier slash of that round has no table this node can read yet/);
  }
  // the blocks say the owner took it back by the return leaf: it paid nobody, and the later bond pays the whole loss
  const back = serializeSpend({ version: 2, locktime: 0, inputs: [{ txid: fromHex(EARLIER.start).reverse(), vout: 0, sequence: clocks.returnBlocks }], outputs: [{ value: 999_000n, script: fromHex(`5120${'e8'.repeat(32)}`) }], witnesses: [[new Uint8Array(64)]] });
  const backTxid = toHex([...parseTransaction(back).txid].reverse()), spentAt = EARLIER.height + clocks.returnBlocks;
  let reads = 0;
  const r = world({ txOut: earlierOut({ gone: true }), held: new Map([[backTxid, back]]), chainTimeAt: async (h) => h * 600_000,
    spenderOf: async (txid, vout, from, to) => { reads++; return txid === EARLIER.start && vout === 0 && from <= spentAt && spentAt <= to ? { txid: backTxid, height: spentAt } : null; } });
  for (const db of r.dbs.values()) putRebuilt(db);
  const seat = r.runs.get(A[0].hex);
  for (let i = 0; i < 4 && !paysThePlayer(seat); i++) await seat.pass();
  assert.deepEqual(paysThePlayer(seat), [LOSS], 'the hold went back: nothing was paid before');
  const before = reads;
  await seat.pass();
  assert.equal(reads, before, 'the blocks are read once a tip, not at every pass');
  // a node that hands out no blocks reads no return: its own wait, and it signs no table that guesses
  const blindNode = world({ txOut: earlierOut({ gone: true }) });
  for (const db of blindNode.dbs.values()) putRebuilt(db);
  await blindNode.runs.get(A[0].hex).pass();
  assert.equal(paysThePlayer(blindNode.runs.get(A[0].hex)), null);
});

