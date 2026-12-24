// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT A SEAT KEEPS OF A SLASH, UNTIL WHEN, AND WHERE A SEAT THAT LACKS IT GETS IT (kanban #6134 step 2, #6243, #6248; spec/tla/slash-close/DESIGN.md "What a seat keeps"). Real start
// transactions on one chain whose blocks can be taken back; each seat has its own store and runs the pass the server runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { arbitrationCommitment } from '../../arena-protocol/src/arbitration-tx.js';
import { slashStartLeaf } from '../../arena-protocol/src/bond-script.js';
import { serializeSpend } from '../../arena-protocol/src/bond-spend.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { taggedHash, toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { tweakPoint } from '../src/curve.js';
import { createSlashRelease } from '../src/slash-release-run.js';
import { KEPT_FOR_GOOD, keptUntil, slashEntryBytes } from '../src/slash-keep.js';
import { createSlashStarts } from '../src/slash-starts.js';
import { askInTurn } from '../src/peer-read.js';
import { openStore } from '../src/store.js';
import { pruneRelayed, pruneTranscripts, pruneUnusedRounds } from '../src/transcript-prune.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const person = (n) => { const secret = taggedHash('ARENA/test/SlashKeeps', Uint8Array.from([n])); return { secret, key: schnorr.getPublicKey(secret), hex: toHex(schnorr.getPublicKey(secret)) }; };
const display = (internal) => toHex(Uint8Array.from(internal).reverse());
const range = (n) => Array.from({ length: n }, (_, i) => i);
const p2tr = (n) => fromHex(`5120${toHex(b32(n))}`);
const clocks = { holdBlocks: 1, returnBlocks: 36, fallbackBlocks: 24 };
const BOND = 1_000_000n, census = person(90), ROUND = b32(0x51), RID = toHex(ROUND);
const txOf = (inputs, outputs, witnesses = inputs.map(() => [new Uint8Array(64)])) => {
  const raw = serializeSpend({ version: 2, locktime: 0, inputs: inputs.map(([txid, vout]) => ({ txid: fromHex(txid).reverse(), vout, sequence: 0xfffffffd })), outputs, witnesses });
  return { raw, tx: parseTransaction(raw), txid: display(parseTransaction(raw).txid) };
};

/** One chain: `mine(...txs)` puts them in the next block, `back(n)` takes the last n blocks away. */
function chainAt(height) {
  const blocks = [], c = {
    first: height + 1, get tip() { return height + blocks.length; }, read: [],
    mine: (...txs) => { blocks.push(txs); return c.tip; }, skip: (to) => { while (c.tip < to) c.mine(); }, back: (n) => blocks.splice(-n),
    all: (to = c.tip) => blocks.flatMap((txs, i) => txs.map((t) => ({ ...t, height: height + 1 + i }))).filter((t) => t.height <= to),
    spender: (txid, vout, to) => c.all(to).find((t) => t.tx.inputs.some((i) => display(i.previousTxid) === txid && i.previousVout === vout)),
    rawTx: async (txid) => c.all().find((t) => t.txid === txid)?.raw ?? null,
    txOut: async (txid, vout) => { const t = c.all().find((x) => x.txid === txid); return t && t.tx.outputs[vout] && !c.spender(txid, vout) ? { sats: t.tx.outputs[vout].value, script: toHex(t.tx.outputs[vout].script), confirmations: c.tip - t.height + 1 } : null; },
    spenderOf: async (txid, vout, from, to) => { c.read.push([from, to]); const s = c.spender(txid, vout, to); return s && s.height >= from ? { txid: s.txid, height: s.height } : null; },
  };
  return c;
}
/** A bond, and the starts of it: each filer's has its own fee coin, so its own txid. */
const bondOf = (n, node = person(40 + n)) => {
  const made = txOf([[toHex(b32(0xc0 + n)), 0]], [{ value: 1n, script: p2tr(1) }, { value: BOND, script: p2tr(0x74) }]), proofBytes = Uint8Array.of(7, 7, n), proofId = taggedHash('ARENA/v1/SlashProof', proofBytes);
  const startBy = (filer) => {
    const coin = txOf([[toHex(b32(0xd0 + filer)), n]], [{ value: 700n, script: p2tr(0x73) }]);
    const start = txOf([[made.txid, 1], [coin.txid, 0]], [{ value: BOND, script: p2tr(0x75) }, arbitrationCommitment(proofId, 100, new TextEncoder().encode('arena'))],
      [[new Uint8Array(64), new Uint8Array(65), slashStartLeaf(node.key, census.key), new Uint8Array(65)], [new Uint8Array(64)]]);
    return { ...start, coin };
  };
  return { n, node, made, proofBytes, proofId, startBy };
};
const spendHold = (start) => txOf([[start.txid, 0]], [{ value: BOND - 500n, script: p2tr(0x76) }]);

/** Seats beside one chain. `census(h)` is what main.js censusEntriesAt answers: each bond unspent or started at that height. */
function seatsOn(c, bonds, { seats = range(3).map((i) => person(1 + i)), doors = new Map(), store = () => new DatabaseSync(':memory:') } = {}) {
  const urlOf = (k) => `http://seat-${k}`, runs = new Map(), dbs = new Map(), asked = [], logs = [], censusReads = [];
  const censusOf = (h) => [...bonds.flatMap(({ made, node }) => {
    if (!c.all(h).some((t) => t.txid === made.txid)) return [];
    const by = c.spender(made.txid, 1, h), hold = by && !c.spender(by.txid, 0, h) && by.tx.outputs[0].value === BOND ? { txid: toHex(by.tx.txid), vout: 0, height: by.height } : null;
    return by && !hold ? [] : [{ pubkey: node.key, txid: made.tx.txid, vout: 1, bondSats: String(BOND), script: p2tr(0x74), ...(hold ? { hold } : {}), advert: { bondScriptTemplateVersion: 3, censusKey: census.key, ownerPubkey: node.key, bondMaturityHeight: 600 } }];
  }), ...[...seats.map((s) => s.key), ...[...doors.keys()].map(fromHex)].map((key) => ({ pubkey: key, txid: b32(1), vout: 0, bondSats: String(BOND), advert: {} }))];
  const fetchFn = async (url) => {
    const u = new URL(url), k = u.host.slice(5), answer = (body, status = 200) => ({ ok: status === 200, status, json: async () => body, text: async () => JSON.stringify(body) });
    asked.push([k, u.pathname]);
    if (doors.has(k)) return answer(doors.get(k)(u));
    if (!runs.has(k)) return answer({}, 404);
    if (u.pathname === '/slash-releases') return answer({ node: k, starts: u.searchParams.get('names') === '1' ? runs.get(k).startsNamed() : runs.get(k).list() });
    return u.pathname === '/slash-release' ? answer(runs.get(k).served(u.searchParams.get('start'))) : answer({}, 404);
  };
  const start = (p) => {
    if (!dbs.has(p.hex)) dbs.set(p.hex, store());
    runs.set(p.hex, createSlashRelease({ key: p.key, secret: p.secret, networkId: NETWORK_ID_REGTEST, clocks, db: dbs.get(p.hex), tweakPoint, tipHeight: async () => c.tip, entriesAtTip: async () => censusOf(c.tip),
      entriesAt: async (h) => { censusReads.push(h); return censusOf(h); }, rawTx: c.rawTx, txOut: c.txOut, unspent: async (t, v) => !!(await c.txOut(t, v)), spenderOf: c.spenderOf,
      fetchProof: async (id) => bonds.find((b) => toHex(b.proofId) === toHex(id))?.proofBytes ?? null, judge: Object.assign(async () => ({ verdict: null, why: 'not judged here' }), { read: () => ({ ok: true, roundId: ROUND, contract: { censusHeight: 90 } }) }),
      panelsOf: () => ({ ok: false }), lossesFor: async () => ({ ok: false }), send: async () => { throw new Error('nothing is sent here'); }, urlOf, fetchFn, log: (l) => logs.push(l) }));
  };
  for (const p of seats) start(p);
  const rows = (p) => dbs.get(p.hex).prepare('SELECT start, height, round_id FROM slash_holds ORDER BY start').all().map((r) => [r.start, r.height, r.round_id]);
  return { seats, start, rows, asked, logs, censusReads, db: (p) => dbs.get(p.hex), run: (p) => runs.get(p.hex),
    /** A pass, and what it asked the peers for beside it. */
    pass: async (list = seats) => { for (const p of list) { await runs.get(p.hex).pass(); await runs.get(p.hex).readMissed(); } } };
}
/** A bond at block 101, started by filer 1 at block 110. */
async function started({ spent = false, ...o } = {}) {
  const c = chainAt(100), bond = bondOf(1), first = bond.startBy(1), other = bond.startBy(2);
  c.mine(bond.made, first.coin, other.coin);
  const w = seatsOn(c, [bond], o);
  c.skip(109); c.mine(first);
  await w.pass();
  if (spent) { c.mine(spendHold(first)); await w.pass(); }
  for (const p of w.seats) assert.deepEqual(w.rows(p), [[first.txid, 110, RID]]);
  return { c, w, bond, first, other };
}

// ---- THE START ROWS (#6243, #6248) ----
test('#6248: a start mined again at another height has that height at every seat, with its hold unspent or already spent', async () => {
  for (const spent of [false, true]) {
    const { c, w, first } = await started({ spent });
    c.back(spent ? 2 : 1); c.mine(); c.mine(); c.mine(first);
    if (spent) c.mine(spendHold(first));
    await w.pass();
    for (const p of w.seats) assert.deepEqual(w.rows(p), [[first.txid, 112, RID]], `spent ${spent}`);
  }
});

test('#6243: another filer\'s start mined in its place takes the row\'s place, and a start on the chain no more has none', async () => {
  for (const spent of [false, true]) {
    const { c, w, first, other } = await started({ spent });
    c.back(spent ? 2 : 1); c.mine(other);
    if (spent) c.mine(spendHold(other));
    c.mine();
    await w.pass();
    // WITH THE HOLD SPENT THE CENSUS NAMES IT NO MORE: the old row goes, and the new start comes from a peer that saw it (below)
    for (const p of w.seats) assert.deepEqual(w.rows(p), spent ? [] : [[other.txid, 110, RID]], `spent ${spent}`);
    if (spent) continue;
    c.back(2); c.mine(); c.mine(); c.mine();
    await w.pass();
    for (const p of w.seats) assert.deepEqual(w.rows(p), [], 'the bond is unspent again');
    c.mine(first); await w.pass();
    for (const p of w.seats) assert.deepEqual(w.rows(p), [[first.txid, c.tip, RID]], 'and started again');
  }
});

test('a seat that was down through the reorg corrects its row when it is back, 300 blocks later, and reads no block for it any more once it did', async () => {
  const { c, w, first } = await started({ spent: true });
  c.back(2); c.mine(); c.mine(first); c.mine(spendHold(first)); c.skip(412);
  const [p] = w.seats;
  w.start(p);
  await w.pass([p]);
  assert.deepEqual(w.rows(p), [[first.txid, 111, RID]]);
  const read = c.read.length;
  for (const h of [413, 414]) { c.skip(h); await w.pass([p]); }
  assert.equal(c.read.length, read);
});

test('a seat that cannot read what spent the bond keeps the row as it is', async () => {
  const { c, w, first } = await started({ spent: true });
  c.spenderOf = async () => { throw new Error('Block not available (pruned data)'); };
  const [p] = w.seats;
  w.start(p); c.mine(); await w.pass([p]);
  assert.deepEqual(w.rows(p), [[first.txid, 110, RID]]);
});

test('a seat with empty tables gets the starts it missed from a peer, spent holds too, and reads each off its own chain', async () => {
  for (const spent of [false, true]) {
    const { c, w, bond, first } = await started({ spent });
    const late = person(20), fresh = seatsOn(c, spent ? [bond] : [], { seats: [late], doors: new Map([[w.seats[0].hex, () => ({ starts: w.run(w.seats[0]).startsNamed() })]]) });
    await fresh.pass();
    assert.deepEqual(fresh.rows(late), spent ? [[first.txid, 110, RID]] : [], spent ? 'the hold is spent and in no census at the tip' : 'a bond its own census does not know is none');
  }
});

test('what a dishonest peer names writes no row, costs one census a liar an asking, and hides no start an honest one names', async () => {
  const { c, w, bond, first } = await started({ spent: true });
  const plain = txOf([[toHex(b32(0xee)), 0]], [{ value: 5n, script: p2tr(3) }]);
  const forged = txOf([[toHex(b32(0xef)), 0]], [{ value: BOND, script: p2tr(0x75) }, arbitrationCommitment(bond.proofId, 100, new TextEncoder().encode('arena'))], [[new Uint8Array(64), new Uint8Array(65), slashStartLeaf(person(66).key, census.key), new Uint8Array(65)]]);
  c.mine(plain, forged);
  const lies = [null, 7, { start: 'zz', height: 1 }, { start: 'aa'.repeat(32), height: -1 }, { start: 'aa'.repeat(32), height: 1e9 }, { start: plain.txid, height: c.tip }, { start: forged.txid, height: c.tip }, { start: first.txid, height: 105 },
    ...range(500).map((i) => ({ start: toHex(taggedHash('ARENA/test/Lie', Uint8Array.of(i & 255, i >> 8))), height: 110 }))];
  const late = person(20), liars = range(8).map((i) => person(21 + i).hex), honest = w.seats[0].hex;
  const fresh = seatsOn(c, [bond], { seats: [late], doors: new Map([...liars.map((k) => [k, () => ({ starts: lies })]), [honest, () => ({ starts: w.run(w.seats[0]).startsNamed() })]]) });
  await fresh.pass();
  assert.deepEqual(fresh.rows(late), []);
  assert.ok(fresh.censusReads.length >= 1 && fresh.censusReads.length <= liars.length, `${fresh.censusReads.length} censuses read for eight liars with 503 made-up starts each`);
  c.skip(c.tip + 6); await fresh.pass();
  assert.deepEqual(fresh.rows(late), [[first.txid, 110, RID]], 'the ninth peer is asked the next time');
});

test('an older seat, which answers with all it built, names its starts just as well', async () => {
  const { c, w, bond, first } = await started({ spent: true });
  const late = person(20), fresh = seatsOn(c, [bond], { seats: [late], doors: new Map([[w.seats[0].hex, () => ({ node: 'x', starts: w.run(w.seats[0]).list() })]]) });
  await fresh.pass();
  assert.deepEqual(fresh.rows(late), [[first.txid, 110, RID]]);
});

test('a peer that does not answer holds no pass up', async () => {
  const { c, w, bond } = await started();
  const fresh = seatsOn(c, [bond], { seats: [person(20)], doors: new Map([[w.seats[0].hex, () => new Promise(() => {})]]) });
  await fresh.run(fresh.seats[0]).pass();
  assert.ok(fresh.asked.some(([, path]) => path === '/slash-releases'), 'asked, and not waited for');
  assert.equal(fresh.rows(fresh.seats[0]).length, 1, 'the start its own census names is read');
});

// ---- MAY THIS SEAT LACK A START (slash-starts.js lacksStart): one peer that names it is enough, and the chain answers ----
const WAITS = /peers have not told it yet/, UNHELD = /has not held against its own chain yet/, UNREAD = /cannot read off its own chain/;
const named = (i, height = 110 + i) => ({ start: toHex(b32(0xa0 + i)), height }), S = named(0);
const peersOf = (n, naming, says = [S]) => new Map(range(n).map((i) => [`p${i}`, i < naming ? says : []]));
/** This seat's census of a block: the bonds those starts started in it. */
const shows = (...starts) => async (h) => starts.filter((s) => s.height === h).map((s) => ({ advert: {}, hold: { txid: toHex(fromHex(s.start).reverse()), height: h } }));
/** A seat beside peers that each name a list (a function: what it names now; null: no answer), asked at each of `tips`. `census(height, nth read)` is its own; a start it shows gets its row. */
async function asks(lists, { rows = [], tips = [600], census = async () => null } = {}) {
  const db = new DatabaseSync(':memory:'), logs = [], reads = [];
  db.exec('CREATE TABLE slash_holds (start TEXT PRIMARY KEY, height INTEGER, over INTEGER); CREATE TABLE slash_ended (start TEXT PRIMARY KEY, height INTEGER); CREATE TABLE slash_confirmed (start TEXT PRIMARY KEY)');
  const row = (table, start, height) => db.prepare(`INSERT INTO ${table} (start, height) VALUES (?, ?)`).run(start, height);
  for (const [table, s] of rows) row(table, s.start, s.height);
  const s = createSlashStarts({ me: 'me', db, tipHeight: async () => tips[0], txOut: async () => null, entriesAt: async (h) => { reads.push(h); return census(h, reads.length); }, peers: () => ['me', ...lists.keys()], urlOf: (k) => `http://${k}`,
    readStart: async (e) => { row('slash_holds', toHex(fromHex(e.hold.txid).reverse()), e.hold.height); }, log: (l) => logs.push(l),
    getJson: async (url) => { const said = lists.get(new URL(url).host); if (!said) throw new Error('no answer'); return { starts: typeof said === 'function' ? said() : said }; } });
  const before = s.lacksStart(100, 200, tips[0]);
  for (const tip of tips) await s.readMissed(tip);
  return { before, lacks: (from = 100, to = 200, tip = tips.at(-1)) => s.lacksStart(from, to, tip), logs, reads, held: () => db.prepare('SELECT start FROM slash_holds ORDER BY height').all().map((r) => r.start) };
}

test('a seat waits until its peers have answered, and again when their lists are older than 12 blocks', async () => {
  const quiet = await asks(peersOf(8, 0));
  assert.match(quiet.before, WAITS);
  assert.deepEqual([quiet.lacks(), quiet.lacks(100, 200, 612)], [null, null]);
  assert.match(quiet.lacks(100, 200, 613), WAITS, 'a machine that slept');
  assert.match((await asks(peersOf(8, 8, null), { tips: [600, 606, 612] })).lacks(), WAITS, 'however often nobody answers');
  assert.equal((await asks(peersOf(1, 0))).lacks(), null, 'the only peer there is');
  const alone = await asks(new Map());
  assert.match(alone.before, WAITS, 'before the first pass it does not know its peers');
  assert.equal(alone.lacks(), null, 'nobody to ask');
});

test('a start that one peer of eight names stops this seat until its own chain shows it; silence of the others proves nothing', async () => {
  for (const naming of [1, 3, 8]) {
    const blind = await asks(peersOf(8, naming));
    assert.match(blind.lacks(), UNREAD, `${naming} of 8 name it, and this seat's census of that block cannot be read`);
    assert.equal(blind.lacks(111, 200), null, 'one that started at another time is of no matter');
    assert.equal(blind.logs.filter((l) => UNREAD.test(l)).length, 1, 'said once in the log');
    const sees = await asks(peersOf(8, naming), { census: shows(S) });
    assert.deepEqual([sees.lacks(), sees.held(), sees.reads], [null, [S.start], [110]], `${naming} of 8: read once, and its row is there`);
  }
  for (const table of ['slash_holds', 'slash_ended']) assert.equal((await asks(peersOf(8, 8), { rows: [[table, S]] })).lacks(), null, table);
});

test('a start the chain refuses stops nothing, however many name it, and whoever names one loses what else he named', async () => {
  const all = await asks(peersOf(8, 8), { census: async () => [] });
  assert.deepEqual([all.lacks(), all.held(), all.reads], [null, [], [110]], 'eight name it; one census says no for all of them');
  const lies = range(1000).map((i) => ({ start: toHex(taggedHash('ARENA/test/Lie', Uint8Array.of(i & 255, i >> 8))), height: 100 + (i % 100) })), T = named(7, 150);
  const mixed = await asks(new Map([['liar', lies], ['honest', [T]], ...range(6).map((i) => [`p${i}`, []])]), { census: shows(T) });
  assert.deepEqual([mixed.lacks(), mixed.held(), mixed.reads.length], [null, [T.start], 2], 'a thousand made-up starts cost one census, and the true one beside them is read in the same asking');
  let asked = 0;
  const fresh = () => { asked++; return range(1000).map((i) => ({ start: toHex(taggedHash('ARENA/test/Lie2', Uint8Array.of(asked, i & 255, i >> 8))), height: 100 + (i % 100) })); };
  const again = await asks(new Map([['liar', fresh], ...range(7).map((i) => [`p${i}`, []])]), { census: async () => [], tips: [600, 606, 612, 618] });
  assert.deepEqual([again.lacks(), again.reads.length], [null, 4], 'new made-up starts at every asking: one census an asking, and nothing waits between two askings');
});

test('what a peer named stays until it is read: the fifth start of a list, and one whose block could not be read the first time', async () => {
  const five = range(5).map((i) => named(i)), one = (tips) => asks(new Map([['knows', five], ...range(7).map((i) => [`p${i}`, []])]), { census: shows(...five), tips });
  const first = await one([600]);
  assert.deepEqual([first.held(), first.reads], [five.slice(0, 4).map((s) => s.start), [110, 111, 112, 113]], 'four of one peer at an asking');
  assert.match(first.lacks(), UNHELD, 'the fifth is named and not read: nothing of its time is signed');
  assert.equal(first.lacks(100, 113), null);
  const second = await one([600, 606]);
  assert.deepEqual([second.lacks(), second.held().length, second.reads.length], [null, 5, 5]);
  const late = (tips) => asks(peersOf(8, 1), { census: (h, nth) => (nth === 1 ? null : shows(S)(h)), tips });
  assert.match((await late([600])).lacks(), UNREAD);
  assert.deepEqual([(await late([600, 606])).lacks(), (await late([600, 606])).held()], [null, [S.start]], 'read again 6 blocks later');
});

// ---- UNTIL WHEN (slash-keep.js; the closings' own moments: slash-held-run.test.js) ----
test('the rule of each kind, from what the chain says of the round\'s bonds', () => {
  const DAY31 = 31 * 86400, h = (closed, emptied, spentSec, closing = false) => ({ closed, emptied, spentSec, closing }), open = h(0, 0, 100), closed = h(1, 0, 100, true), over = h(1, 1, 100, true), unspent = h(0, 0, null), returned = h(1, 1, 100);
  for (const [round, transcripts, entryProofs, start] of [[[open], true, true, true], [[closed], false, false, true], [[over], false, false, false], [[over, unspent], true, false, true], [[over, closed], false, false, true],
    [[returned], false, true, false], [[returned, over], false, false, false]]) {
    assert.deepEqual([keptUntil.transcripts(round), keptUntil.entryProofs(round), keptUntil.start(round[0], round, 100 + DAY31 + 1)], [transcripts, entryProofs, start]);
  }
  assert.deepEqual([keptUntil.start(over, [over], 100 + DAY31), keptUntil.start(over, [over], 100 + DAY31 + 1)], [true, false]);
});

const blob = (n) => Buffer.alloc(32, n), NOW = 1000;
/** A seat's store of the slashed round past its claim window: entry 1 has three signatures, 2 three and five FINALs, 3 two signatures, 4 a signature and two re-runs. Round 9 has no slash. */
function slashedStore() {
  const c = chainAt(100), bond = bondOf(1), first = bond.startBy(1), db = openStore(':memory:'), p = person(1);
  c.mine(bond.made, first.coin); c.skip(109); c.mine(first);
  const w = seatsOn(c, [bond], { seats: [p], store: () => db });
  const rounds = [[Buffer.from(ROUND), [1, 2, 3, 4]], [blob(9), [5]]], signed = { 1: 3, 2: 3, 3: 2, 4: 1, 5: 3 };
  for (const [rid, entries] of rounds) {
    db.prepare('INSERT INTO rounds (round_id, contract, opened_ms) VALUES (?, ?, 0)').run(rid, Buffer.from([1]));
    for (const n of entries) {
      db.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, 0)').run(blob(n), rid, Buffer.from([n]));
      db.prepare('INSERT INTO lag_refused_marks (checkpoint_id, round_id, refused_ms, entry_id, tick) VALUES (?, ?, 0, ?, 1)').run(blob(200 + n), rid, blob(n));
      for (const t of range(3)) db.prepare('INSERT INTO ticks (round_id, entry_id, tick, words) VALUES (?, ?, ?, ?)').run(rid, blob(n), t, Buffer.from([t]));
      for (const k of range(signed[n])) db.prepare('INSERT INTO results (round_id, entry_id, node_pubkey, result_id, bytes, seen_ms) VALUES (?, ?, ?, ?, ?, 0)').run(rid, blob(n), blob(60 + k), blob(70 + k), Buffer.from([0]));
      const relayed = Buffer.concat([Buffer.from([9, 0, 1]), rid, Buffer.alloc(40, n)]);
      db.prepare('INSERT INTO relayed (hash, bytes, seen_ms, entry_id, round_id) VALUES (?, ?, 0, ?, ?)').run(blob(100 + n), relayed, blob(n), rid);
    }
  }
  for (const k of range(5)) db.prepare('INSERT INTO final_sigs (round_id, entry_id, run_id, signer_pubkey, bytes, seen_ms) VALUES (?, ?, ?, ?, ?, 0)').run(Buffer.from(ROUND), blob(2), blob(80), blob(60 + k), Buffer.from([0]));
  for (const k of range(2)) db.prepare('INSERT INTO reruns (round_id, entry_id, signer_node_pubkey, bytes, seen_ms) VALUES (?, ?, ?, ?, 0)').run(Buffer.from(ROUND), blob(4), blob(60 + k), Buffer.from([0]));
  for (const id of [Buffer.from(bond.proofId), blob(111)]) db.prepare('INSERT INTO relayed (hash, bytes, seen_ms, round_id) VALUES (?, ?, 0, ?)').run(id, Buffer.from([1, 2, 3]), Buffer.from(ROUND));
  const prune = () => { const r = pruneTranscripts({ db, nowMs: NOW, keptUntil: () => NOW }); pruneRelayed({ db, nowMs: NOW, keptUntil: () => NOW }); return r; };
  const left = () => ({ runs: db.prepare('SELECT DISTINCT entry_id FROM ticks ORDER BY entry_id').all().map((r) => r.entry_id[0]), marks: db.prepare('SELECT COUNT(*) AS n FROM lag_refused_marks').get().n,
    copies: db.prepare('SELECT hash FROM relayed WHERE entry_id IS NOT NULL ORDER BY hash').all().map((r) => r.hash[0] - 100), proofs: db.prepare('SELECT hash FROM relayed WHERE entry_id IS NULL').all().map((r) => toHex(new Uint8Array(r.hash))) });
  return { db, w, p, bond, prune, left };
}

test('§34\'s exception: past the claim window the runs stay that three seats signed and no five FINALs name, from the fraud proof read until the round\'s last escrow is closed', async () => {
  const { db, w, p, bond, prune, left } = slashedStore();
  await w.pass();
  assert.deepEqual(w.rows(p).map((r) => r[2]), [RID]);
  prune();
  assert.deepEqual(left(), { runs: [1, 4], marks: 2, copies: [1, 4], proofs: [toHex(bond.proofId)] });
  assert.deepEqual(prune(), { pruned: [], kept: 1, rows: 0 }, 'the next one has nothing to delete and says so');
  db.exec('UPDATE slash_holds SET closed = 1, emptied = 0');
  prune();
  assert.deepEqual(left(), { runs: [], marks: 0, copies: [], proofs: [toHex(bond.proofId)] }, 'closed: the fraud proof stays with its start row');
  const over = 'INSERT INTO slash_ended (start, height, round_id, proof_id, node) SELECT start, height, round_id, proof_id, node FROM slash_holds';
  db.exec(`${over}; DELETE FROM slash_holds`);
  prune();
  assert.deepEqual(left().proofs, [toHex(bond.proofId)], 'and when that has gone: a seat with a new store reads the round with it');
  db.exec('DELETE FROM slash_ended');
  prune();
  assert.deepEqual(left().proofs, []);
});

test('ruling B: whatever a seat prunes, and however long after, the entries of a round and what was signed for them stay, and so do the bytes it was handed', async () => {
  const { db, w, prune } = slashedStore(), counts = () => KEPT_FOR_GOOD.map((t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n);
  await w.pass();
  assert.equal(slashEntryBytes(db).keep(RID, { entryId: b32(1), runId: b32(80), entry: Uint8Array.of(1), result: Uint8Array.of(0) }), true);
  const all = counts(), later = NOW + 100 * 365 * 86400000;
  assert.ok(all.every((n) => n > 0), `${all}`);
  const everyPrune = () => { prune(); pruneRelayed({ db, nowMs: later, keptUntil: () => NOW }); return pruneUnusedRounds({ db, nowMs: later, goesAt: () => 0 }); };
  assert.equal(everyPrune().deleted, 0, 'both rounds have entries');
  db.exec('UPDATE slash_holds SET closed = 1, emptied = 1');
  everyPrune();
  db.exec('DELETE FROM slash_holds');             // the slash itself is long over
  assert.equal(everyPrune().deleted, 0);
  await w.pass();
  assert.deepEqual(counts(), all);
  // AND NO OTHER CODE OF THE SEAT DOES: a delete added anywhere is read here
  const src = new URL('../src/', import.meta.url), files = readdirSync(src, { recursive: true }).filter((f) => f.endsWith('.js'));
  const deletes = new RegExp(`(DELETE\\s+FROM|DROP\\s+TABLE(\\s+IF\\s+EXISTS)?|REPLACE\\s+INTO)\\s+(main\\.)?(${KEPT_FOR_GOOD.join('|')})\\b`, 'i');
  assert.ok(files.length > 100 && deletes.test('DELETE FROM entries WHERE 1'));
  assert.deepEqual(files.filter((f) => deletes.test(readFileSync(new URL(f, src), 'utf8'))), []);
});

test('a store without a slash is pruned as before, also one that has no table of slashes', async () => {
  for (const noTable of [false, true]) {
    const { db, w, prune, left } = slashedStore();
    if (noTable) db.exec('DROP TABLE slash_holds'); else assert.equal(w.db(w.seats[0]).prepare('SELECT COUNT(*) AS n FROM slash_holds').get().n, 0);
    prune();
    assert.deepEqual(left(), { runs: [], marks: 0, copies: [], proofs: [] });
  }
});

test('what the first 32 seats keep back, the next 32 are asked for', async () => {
  const ask = askInTurn(32), seats = range(50), asked = [];
  const from40 = async (k) => { asked.push(k); if (k === 3) throw new Error('no answer'); return k === 40 ? 'the proof' : null; };
  assert.equal(await ask(seats, from40), null);
  assert.deepEqual(asked, range(32));
  assert.equal(await ask(seats, from40), 'the proof');
  assert.deepEqual(asked.slice(32), range(9).map((i) => 32 + i));
  assert.equal(await askInTurn(32)([], from40), null);
});
