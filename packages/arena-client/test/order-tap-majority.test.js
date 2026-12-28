// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A cancel or a sell stands once a majority of the round's seats took it. The press waited for every seat all the same: 15 s with one seat
// that hangs, and "cancel all" goes order by order.
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const from = PAGE.indexOf('    window.ARENA_ORDER_ACTS = (() => {');
const ACTS = PAGE.slice(from, PAGE.indexOf('\n    })();\n', from) + 10);
const ENTRY = 'ab'.repeat(32), HANGS = null;

/** The page's acts on one order over seven seats; `answers[i]` is seat i's status, HANGS for one that never answers; `own`: the seats that run the round. */
function order(answers, { host = (i) => `http://s${i}.test`, own = [] } = {}) {
  const nodes = answers.map((_, i) => host(i)), posted = [], kept = [], late = [], ended = [];
  const pick = { entryIdHex: ENTRY, roundIdHex: 'cd'.repeat(32), nodes, order: { sessionKeyPkcs8: '00' } };
  const fetch = async (url, { signal }) => {
    const i = nodes.findIndex((n) => url.startsWith(n + '/')); posted.push(i);
    if (answers[i] === HANGS) await new Promise((r, no) => { late.push(r); signal.addEventListener('abort', () => { ended.push(i); no(signal.reason); }); });
    return { ok: answers[i] === 200, status: answers[i] ?? 503, text: async () => 'busy' };
  };
  const ARENACLIENT = { fromHex: (h) => Uint8Array.from(Buffer.from(h, 'hex')), toHex: (b) => Buffer.from(b).toString('hex'), orderCancelId: () => new Uint8Array(32), orderSellId: () => new Uint8Array(32),
    handoffRecordOf: () => ({ hosters: own.map((i) => ({ node: `n${i}`, origin: host(i) })) }), orderPlacedSeats: (n) => Math.floor((n - 1) / 3) + 1 };
  const window = { ARENA_BROWSER_STORE: () => ({ getItem: () => null }) }, crypto = { subtle: { importKey: async () => ({}), sign: async () => new ArrayBuffer(64) } };
  new Function('window', 'readPicks', 'rememberPick', 'ARENACLIENT', 'crypto', 'fetch', 'setTimeout', ACTS)(window, () => [pick], (x) => kept.push(structuredClone(x.order)), ARENACLIENT, crypto, fetch, (f, ms) => setTimeout(f, ms).unref());
  return { acts: window.ARENA_ORDER_ACTS, pick, posted, kept, late, ended };
}
const presses = { cancel: (o) => o.acts.cancel(ENTRY), sell: (o) => o.acts.sell(ENTRY, 0, 48000, 1000) };
const first = (p) => Promise.race([p, new Promise((r) => setTimeout(r, 200, 'still waiting'))]);

for (const [name, press] of Object.entries(presses)) {
  test(`${name}: four of seven took it, the hanging seats do not hold the press`, async () => {
    const o = order([HANGS, 200, 200, HANGS, 200, 200, HANGS]);
    const got = await first(press(o));
    assert.equal(got.ok, true);
    assert.deepEqual(o.posted, [0, 1, 2, 3, 4, 5, 6], 'every seat is posted to');
    assert.equal(o.kept.length, 1);
  });

  test(`${name}: short of a majority every seat is waited for, and a late yes still counts`, async () => {
    const o = order([200, 200, 200, 503, 503, 503, HANGS]);
    const press_ = press(o);
    assert.equal(await first(press_), 'still waiting');
    o.late[0]();
    assert.equal((await press_).ok, false, 'three of seven is no majority');
    assert.equal(o.kept.length, 0);
    const yes = order([200, 200, 200, 503, 503, 200, 503]);
    assert.equal((await press(yes)).ok, true);
  });

  test(`${name}: the posts left over are ended 3 s after the majority, those of a press without one after 15 s`, async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const settle = () => new Promise(setImmediate), pass = async (ms) => { await settle(); mock.timers.tick(ms); await settle(); };
      const o = order([200, 200, 200, 200, HANGS, HANGS, HANGS]);
      assert.equal((await press(o)).ok, true);
      await pass(2999); assert.deepEqual(o.ended, []);
      await pass(1); assert.deepEqual(o.ended, [4, 5, 6]);
      const no = order([200, 200, 200, 503, HANGS, HANGS, HANGS]), held = press(no);
      await pass(14999); assert.deepEqual(no.ended, []);
      await pass(1); assert.equal((await held).ok, false);
    } finally { mock.timers.reset(); }
  });

  test(`${name}: a majority of the seats that run the round is enough on a longer list (kanban #6086)`, async () => {
    assert.equal((await first(press(order([200, 200, 200, HANGS, HANGS, HANGS, HANGS], { own: [0, 1, 2, 3] })))).ok, true);
    assert.equal(await first(press(order([200, 200, 503, HANGS, HANGS, HANGS, 200], { own: [0, 1, 2, 3] }))), 'still waiting');
  });

  test(`${name}: seats behind one host are counted by address`, async () => {
    const one = (i) => `http://host.test/seat${i}`;
    assert.equal((await first(press(order([200, 200, 200, 200, HANGS, HANGS, HANGS], { host: one })))).ok, true);
    assert.equal(await first(press(order([200, 200, 200, HANGS, HANGS, HANGS, HANGS], { host: one }))), 'still waiting');
  });
}

// "no such entry" is a verdict only as every seat's word, or that of f + 1 seats of the round (kanban #6086)
test('an order taken back waits for every seat: the first "no such entry" does not settle it', async () => {
  const o = order([404, HANGS, 404]), taken = o.acts.cancel('ef'.repeat(32), { ...o.pick, entryIdHex: 'ef'.repeat(32) });
  assert.equal(await first(taken), 'still waiting');
  o.late[0]();
  assert.equal((await taken).ok, false, 'one seat could not say');
  assert.equal((await order([404, 404, 404]).acts.cancel('ef'.repeat(32), { ...o.pick, entryIdHex: 'ef'.repeat(32) })).ok, true);
  assert.equal(o.kept.length, 0);
});
