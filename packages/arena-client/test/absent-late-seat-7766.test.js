// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7766: the check of the absent claim goes on 0.4 s after most seats answered. A seat that answers after that still counts for what is
// kept: without it the answer was not kept, and every seat was asked again at the next committee check.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { keptAbsenceFor, COMPARE_GRACE_MS } from '../src/committee.js';

const HEADERS = Array(20).fill(new Uint8Array(80).fill(1)), LIVE = new Uint8Array(32).fill(7);
const rootOf = (n) => ({ protocolVersion: 42, censusRoot: new Uint8Array(32).fill(n), censusHeight: 15 });
const ANSWERS = {
  none: () => new Response('no absent claim stood here for that root', { status: 404 }),
  stands: () => new Response(JSON.stringify({ claims: [] })),
  fails: () => new Response(JSON.stringify({ claims: [{ node: '07'.repeat(32), proofs: [] }] })),    // names a node the round's census holds
  broken: () => { throw new Error('the connection broke off'); },
};
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r)); };

/** `first`: the answers that come at once, in the seats' order; null: that seat answers when the test calls answer(i, kind), or never. */
async function check(of, first) {
  mock.timers.enable({ apis: ['setTimeout'] });
  const open = new Map(), out = { got: null, asked: 0 };
  const fetcher = (url) => new Promise((resolve, reject) => {
    out.asked++;
    const i = Number(new URL(url).host.slice(1));
    const answer = (kind) => { try { resolve(ANSWERS[kind]()); } catch (e) { reject(e); } };
    if (first[i]) answer(first[i]); else open.set(i, answer);
  });
  keptAbsenceFor(of, first.map((_, i) => `https://s${i}`), { fetcher, headers: HEADERS, firstHeight: 0, entries: [{ pubkey: LIVE, bondSats: 1n }], bond: {}, verify: () => true })
    .then((got) => { out.got = got; });
  await settle();
  return { out, answer: async (i, kind) => { open.get(i)(kind); await settle(); }, pass: async (ms) => { mock.timers.tick(ms); await settle(); }, end: () => mock.timers.reset() };
}

/** 14 seats, the last one late: how many are asked at the next check of the same census. */
async function askedAgain(of, late, first = Array(13).fill('none')) {
  const one = await check(of, [...first, null]);
  try {
    await one.pass(COMPARE_GRACE_MS);
    assert.equal(one.out.got?.partial, true, 'the check goes on without the late seat');
    await one.pass(200);
    if (late) await one.answer(13, late); else await one.pass(8000);
  } finally { one.end(); }
  const two = await check(of, Array(14).fill('none'));
  try { await two.pass(COMPARE_GRACE_MS); assert.equal(two.out.got?.ok, true); return two.out.asked; } finally { two.end(); }
}

test('#7766: a seat 600 ms late does not have every seat asked again at the next check', async () => {
  assert.equal(await askedAgain(rootOf(21), 'none'), 0);
  assert.equal(await askedAgain(rootOf(22), 'fails', ['fails', ...Array(12).fill('none')]), 0, 'the late claim is one already checked');
});

test('#7766: a late claim not yet checked, a late answer that breaks off and a seat that never answers are not kept as "no claim"', async () => {
  for (const [n, late] of [[31, 'stands'], [32, 'fails'], [33, 'broken'], [34, null]]) assert.equal(await askedAgain(rootOf(n), late), 14, String(late));
});
