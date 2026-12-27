// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// GET /rounds?form=2 (kanban #6940): the list under one signature. The rows of today's answer without their own signatures, one line each; whoever does not
// ask for it gets today's answer; and no asker waits for a signature: then he gets today's form.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { lockRound } from './lock-round-fixture.js';
import { listingSigner } from '../src/listing-sign.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { lobbyListId, listQuestion } from '../../arena-protocol/src/lobby-list.js';
import { lobbyListingId } from '../../arena-protocol/src/lobby-listing.js';

const sha = (...b) => { const h = createHash('sha256'); for (const x of b) h.update(x); return h.digest(); };
/** A reader's check, written here from the form's words and not with the seat's own hash: the head and the rows, or it throws. */
function open(text, asked) {
  const [first, ...lines] = text.split('\n'), head = JSON.parse(first), rows = lines.map((l) => ({ ...JSON.parse(l), line: l }));
  assert.ok(schnorr.verify(fromHex(head.sig), lobbyListId({ nodePubkey: fromHex(head.node), nowMs: head.nowMs, builtMs: head.builtMs, question: head.question, rows: head.rows, listHash: fromHex(head.listHash) }), fromHex(head.node)), 'the head\'s signature');
  assert.equal(head.question, asked, 'the question it answers'); assert.equal(rows.length, head.rows);
  const parts = [...rows].sort((a, b) => (a.id < b.id ? -1 : 1)).flatMap((r) => [Buffer.from(r.id, 'hex'), sha(r.line)]);
  assert.equal(sha(...parts).toString('hex'), head.listHash, 'the rows\' hash');
  return { head, rows: rows.map(({ line, ...r }) => r) };
}
const rowStands = (body, r) => schnorr.verify(fromHex(r.sig), lobbyListingId({ roundId: fromHex(r.id), nodePubkey: fromHex(body.node), nowMs: BigInt(body.nowMs), phase: r.phase,
  assignedHere: r.assignedHere, joined: r.joined, playing: r.playing }), fromHex(body.node));
const at = (d) => async (q) => { const t = performance.now(), r = await fetch(`http://127.0.0.1:${d.port}/rounds${q}`); return { type: r.headers.get('content-type'), text: await r.text(), ms: performance.now() - t }; };
/** The list as soon as it is signed: a first ask may get today's form. */
const list = async (get, q) => { for (let i = 0; i < 50; i++) { const r = await get(q); if (/ndjson/.test(r.type)) return r; await new Promise((ok) => setTimeout(ok, 50)); } throw new Error('no list in the new form'); };

test('#6940 form=2: today\'s rows under one signature; today\'s form stays, and says that the seat knows the other', async () => {
  const w = await lockRound();
  try {
    const d = w.a, get = at(d); d.round.now = () => Number(w.c.committeeTimeMs) + 1;
    const q = `?next=8&compact=1&games=${toHex(w.c.gameId)}`, asked = listQuestion(new URLSearchParams(q));
    const today = await get(q); assert.match(today.type, /^application\/json/);
    const old = JSON.parse(today.text); assert.equal(old.forms, 2); assert.equal(d.listsSigned(), 0, 'nobody asked for it: nothing signed');
    assert.ok(old.rounds.length >= 1 && old.rounds.every((r) => rowStands(old, r)), 'today\'s rows check today\'s way');
    const { text } = await list(get, `${q}&form=2`), { head, rows } = open(text, asked);
    assert.equal(head.form, 2); assert.equal(head.node, old.node); assert.equal(head.nowMs, old.nowMs); assert.ok(Number(head.builtMs) >= Number(head.nowMs));
    assert.deepEqual(rows, old.rounds.map(({ sig, ...r }) => r), 'every field but the row\'s own signature, in the same order');
    assert.ok(!text.split('\n').slice(1).some((l) => l.includes('"sig"')));
    // the same question from another address: the same list, not built or signed again
    for (let i = 0; i < 12; i++) assert.deepEqual(open((await list(get, `?form=2&games=${toHex(w.c.gameId).toUpperCase()}&compact=1&next=8&x=${i}`)).text, asked).rows.map((r) => r.id), rows.map((r) => r.id));
    assert.ok(d.listsSigned() <= 3, `twelve addresses of one question signed ${d.listsSigned()} lists`);   // one, and one more each time the seat learns something new meanwhile
    // a list altered on its way does not pass: a field that is signed nowhere today, a row left out, another question
    const lines = text.split('\n'), row = JSON.parse(lines[1]);
    assert.throws(() => open([lines[0], JSON.stringify({ ...row, entryCloseMs: '1' }), ...lines.slice(2)].join('\n'), asked));
    assert.throws(() => open([lines[0], ...lines.slice(2)].join('\n'), asked)); assert.throws(() => open(text, 'next=1'));
    assert.throws(() => open([JSON.stringify({ ...head, builtMs: String(Number(head.builtMs) + 1) }), ...lines.slice(1)].join('\n'), asked));
    const none = open((await list(get, `?next=8&games=${'ab'.repeat(32)}&form=2`)).text, `next=8&games=${'ab'.repeat(32)}`); assert.deepEqual(none.rows, [], 'no rounds, said and signed');
    assert.match((await get(`${q}&form=3`)).type, /^application\/json/, 'a form it does not know: today\'s');
  } finally { await w.close(); }
});

test('#6940 nobody waits for the list\'s signature: a signer that stands still or fails means today\'s form, and the list comes once it is signed', async () => {
  let hold = null, fail = false, held = 0;
  const makeListingSigner = (secret) => { const s = listingSigner(secret);
    return { close: () => s.close(), sign: async (m, how) => { if (how && how.first) { if (fail) throw new Error('the worker is gone'); held++; await hold; } return s.sign(m, how); } }; };
  const w = await lockRound({ serveOpts: { makeListingSigner } });
  try {
    const d = w.a, get = at(d); d.round.now = () => Number(w.c.committeeTimeMs) + 1;
    await get('?next=8');                                  // the first window built
    let go; hold = new Promise((ok) => { go = ok; });
    const askers = await Promise.all([1, 2, 3].map(() => get('?next=8&form=2')));
    for (const r of askers) { assert.match(r.type, /^application\/json/); const b = JSON.parse(r.text); assert.ok(b.rounds.length && b.rounds.every((x) => rowStands(b, x))); assert.ok(r.ms < 2000, `waited ${Math.round(r.ms)} ms`); }
    assert.equal(held, 1, 'three askers, one signature'); assert.equal(d.listsSigned(), 0);
    // more questions than may wait: the seventeenth is not even handed to the signer
    await Promise.all(Array.from({ length: 20 }, (_, i) => get(`?next=${i + 9}&form=2`))); assert.equal(held, 16);
    go(); hold = null;
    open((await list(get, '?next=8&form=2')).text, 'next=8');
    fail = true; const r = await get('?next=40&form=2'); assert.match(r.type, /^application\/json/); fail = false;
    open((await list(get, '?next=40&form=2')).text, 'next=40');
  } finally { await w.close(); }
});

test('#6940 a seat whose first window is not there signs no empty list: it would carry a later time than the window that comes', async () => {
  let fail = true, first = 0;
  const makeListingSigner = (secret) => { const s = listingSigner(secret);
    return { close: () => s.close(), sign: async (m, how) => { if (how && how.first) first++; else if (fail) throw new Error('no rows signed'); return s.sign(m, how); } }; };
  const w = await lockRound({ serveOpts: { makeListingSigner } });
  try {
    const d = w.a, get = at(d); d.round.now = () => Number(w.c.committeeTimeMs) + 1;
    const r = await get('?next=8&form=2'); assert.match(r.type, /^application\/json/); assert.deepEqual(JSON.parse(r.text).rounds, []); assert.equal(first, 0);
    fail = false; assert.ok(open((await list(get, '?next=9&form=2')).text, 'next=9').rows.length >= 1);
  } finally { await w.close(); }
});

test('#6940 a list that is asked for again and again stays kept, however many other questions come between', async () => {
  const w = await lockRound();
  try {
    const d = w.a, get = at(d); d.round.now = () => Number(w.c.committeeTimeMs) + 1;
    await list(get, '?next=8&form=2');
    for (let i = 0; i < 6; i++) { await Promise.all(Array.from({ length: 12 }, (_, k) => get(`?next=8&ahead=${900000 + 12 * i + k}`))); await list(get, '?next=8&form=2'); }
    assert.ok(d.listsSigned() <= 3, `the players' list was made ${d.listsSigned()} times`);   // one, and one more each time the seat learns something new meanwhile
  } finally { await w.close(); }
});
