// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT A SEAT KEEPS OF A SLASH, UNTIL WHEN, AND WHERE A SEAT THAT LACKS IT GETS IT (kanban #6134 step 2, #6243, #6248; spec/tla/slash-close/DESIGN.md "What a seat keeps"). Real start
// transactions on one chain whose blocks can be taken back; each seat has its own store and runs the pass the server runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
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
function seatsOn(c, bonds, { seats = range(3).map((i) => person(1 + i)), doors = new Map(), entriesAt = undefined } = {}) {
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
    if (!dbs.has(p.hex)) dbs.set(p.hex, new DatabaseSync(':memory:'));
    runs.set(p.hex, createSlashRelease({ key: p.key, secret: p.secret, networkId: NETWORK_ID_REGTEST, clocks, db: dbs.get(p.hex), tweakPoint, tipHeight: async () => c.tip, entriesAtTip: async () => censusOf(c.tip),
      entriesAt: entriesAt === undefined ? async (h) => { censusReads.push(h); return censusOf(h); } : entriesAt, rawTx: c.rawTx, txOut: c.txOut, unspent: async (t, v) => !!(await c.txOut(t, v)), spenderOf: c.spenderOf,
      fetchProof: async (id) => bonds.find((b) => toHex(b.proofId) === toHex(id))?.proofBytes ?? null, judge: Object.assign(async () => ({ verdict: null, why: 'not judged here' }), { read: () => ({ ok: true, roundId: ROUND, contract: { censusHeight: 90 } }) }),
      panelsOf: () => ({ ok: false }), lossesFor: async () => ({ ok: false }), send: async () => { throw new Error('nothing is sent here'); }, urlOf, fetchFn, log: (l) => logs.push(l) }));
  };
  for (const p of seats) start(p);
  const rows = (p) => dbs.get(p.hex).prepare('SELECT start, height, round_id FROM slash_holds ORDER BY start').all().map((r) => [r.start, r.height, r.round_id]);
  return { seats, start, rows, asked, logs, censusReads, db: (p) => dbs.get(p.hex), run: (p) => runs.get(p.hex), pass: async (list = seats) => { for (const p of list) await runs.get(p.hex).pass(); } };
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

test('what a dishonest peer names writes no row, costs four reads an asking, and hides no start an honest one names', async () => {
  const { c, w, bond, first } = await started({ spent: true });
  const plain = txOf([[toHex(b32(0xee)), 0]], [{ value: 5n, script: p2tr(3) }]);
  const forged = txOf([[toHex(b32(0xef)), 0]], [{ value: BOND, script: p2tr(0x75) }, arbitrationCommitment(bond.proofId, 100, new TextEncoder().encode('arena'))], [[new Uint8Array(64), new Uint8Array(65), slashStartLeaf(person(66).key, census.key), new Uint8Array(65)]]);
  c.mine(plain, forged);
  const lies = [null, 7, { start: 'zz', height: 1 }, { start: 'aa'.repeat(32), height: -1 }, { start: 'aa'.repeat(32), height: 1e9 }, { start: plain.txid, height: c.tip }, { start: forged.txid, height: c.tip }, { start: first.txid, height: 105 },
    ...range(500).map((i) => ({ start: toHex(taggedHash('ARENA/test/Lie', Uint8Array.of(i & 255, i >> 8))), height: 110 }))];
  const late = person(20), liars = range(8).map((i) => person(21 + i).hex), honest = w.seats[0].hex;
  const fresh = seatsOn(c, [bond], { seats: [late], doors: new Map([...liars.map((k) => [k, () => ({ starts: lies })]), [honest, () => ({ starts: w.run(w.seats[0]).startsNamed() })]]) });
  let raws = 0; const rawTx = c.rawTx; c.rawTx = async (t) => { raws++; return rawTx(t); };
  fresh.start(late);
  await fresh.pass();
  assert.deepEqual(fresh.rows(late), []);
  assert.ok(raws <= 8 * 4, `${raws} reads for eight liars`);
  assert.ok(fresh.censusReads.length <= 2, `${fresh.censusReads.length} censuses read`);
  c.skip(c.tip + 6); await fresh.pass();
  assert.deepEqual(fresh.rows(late), [[first.txid, 110, RID]], 'the ninth peer is asked the next time');
});

test('an older seat, which answers with all it built, names its starts just as well', async () => {
  const { c, w, bond, first } = await started({ spent: true });
  const late = person(20), fresh = seatsOn(c, [bond], { seats: [late], doors: new Map([[w.seats[0].hex, () => ({ node: 'x', starts: w.run(w.seats[0]).list() })]]) });
  await fresh.pass();
  assert.deepEqual(fresh.rows(late), [[first.txid, 110, RID]]);
});
