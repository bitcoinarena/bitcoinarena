// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6994: the page checks are verified one slice at a time, the login page's asks first. A stranger who always finds unread rows would keep that turn busy and this
// seat's own pull, which its address clock waits for, would never come; and asks waited in a line without end.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { encodePageCheck, pathHashOf, RESULT } from '../../arena-client/src/page-check.js';
import { createPageCheckBook } from '../src/page-checks.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { HOSTED } from './plugins/hosted.js';

const book = () => createPageCheckBook({ db: new DatabaseSync(':memory:'), sliceMs: 0 });
/** A job of two slices that writes its name down at its first. */
function* job(order, name) { order.push(name); yield; }

test('#6994 the seat\'s own pull gets its turn while asks of the login page keep coming', async () => {
  const b = book(), order = [];
  const asks = Array.from({ length: 10 }, (_, i) => b.inTurn('an ask', job(order, `ask ${i}`), { turn: 0 }));
  const pull = b.inTurn('the pull', job(order, 'pull'), { turn: 1 });
  await Promise.all([...asks, pull]);
  assert.ok(order.indexOf('pull') <= 2, `the pull came after ${order.indexOf('pull')} asks: ${order.join(', ')}`);
  assert.equal(order.filter((x) => x.startsWith('ask')).length, 10, 'and every ask was done');
});

test('#6994 asks do not wait in a line without end: the 33rd of a turn is refused, the own pull never is', async () => {
  for (const turn of [0, 2]) {
    const b = book(), order = [];
    const waiting = Array.from({ length: 32 }, () => b.inTurn('an ask', job(order, 'ask'), { turn }));
    await assert.rejects(b.inTurn('an ask', job(order, 'one too many'), { turn }), (e) => e.busy === true);
    const pull = b.inTurn('the pull', job(order, 'pull'), { turn: 1 });
    await Promise.all([...waiting, pull]);
    assert.ok(!order.includes('one too many'));
    await b.inTurn('an ask', job(order, 'later'), { turn }); assert.ok(order.includes('later'), 'room again');
  }
});

test('#6994 a seat with too many asks waiting answers the next with 503, the others with their checks', { timeout: 110000 }, async () => {
  const node = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => true });
  try {
    const me = Buffer.from(node.round.pubkey).toString('hex'), secret = new Uint8Array(32).fill(5), checker = schnorr.getPublicKey(secret), from = Date.now() - 3600e3;
    const put = node.round.db.prepare('INSERT INTO page_checks (subject, checker, at_ms, result, body, path, served) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (let i = 0; i < 600; i++) put.run(me, Buffer.from(checker).toString('hex'), from + i, RESULT.MATCH, Buffer.from(encodePageCheck({ subject: node.round.pubkey, checker,
      bundle: new Uint8Array(32).fill(0xaa), result: RESULT.MATCH, pathHash: pathHashOf('verify.html'), bodyHash: new Uint8Array(32).fill(0xbb), atMs: from + i }, secret)).toString('hex'), null, null);
    // the seat verifies its first slice and goes on only once it refused an ask, so all of them wait at the same moment, however slowly they come (kanban #7750)
    const { setImmediate: soon } = globalThis, held = [];
    globalThis.setImmediate = (...a) => { held.push(a); };
    const goOn = () => { if (globalThis.setImmediate === soon) return; globalThis.setImmediate = soon; for (const a of held.splice(0)) soon(...a); };
    const late = setTimeout(goOn, 30000);
    let got;
    try {
      got = await Promise.all(Array.from({ length: 40 }, () => fetch(`http://127.0.0.1:${node.port}/page-checks?node=${me}`).then(async (r) => { if (r.status === 503) goOn(); return [r.status, await r.text()]; })));
    } finally { clearTimeout(late); goOn(); }
    const refused = got.filter(([s]) => s === 503), answered = got.filter(([s]) => s === 200);
    assert.equal(refused.length + answered.length, 40); assert.ok(refused.length >= 1 && answered.length >= 32, `${answered.length} answered, ${refused.length} refused`);
    assert.match(refused[0][1], /wait already/); assert.ok(answered.every(([, t]) => JSON.parse(t).checks.length === 500));
    assert.equal((await fetch(`http://127.0.0.1:${node.port}/page-checks?node=${me}`)).status, 200, 'and answers again');
  } finally { await node.close(); }
});
