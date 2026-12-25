// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5195: at each committee check of a round that drops absent nodes the page asks every seat for the absent claim, and one silent seat
// of 14 held it for the whole 8 s an answer is allowed. The verdict must not change: only the wait for a seat that cannot change it ends.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { absenceFor, COMPARE_GRACE_MS } from '../src/committee.js';

const HEADER = new Uint8Array(80).fill(1), HEADERS = Array(20).fill(HEADER), LIVE = new Uint8Array(32).fill(7);
const contract = { protocolVersion: 42, censusRoot: new Uint8Array(32).fill(5), censusHeight: 15 };
const ANSWERS = {
  none: () => new Response('no absent claim stood here for that root', { status: 404 }),
  stands: () => new Response(JSON.stringify({ claims: [] })),
  fails: () => new Response(JSON.stringify({ claims: [{ node: '07'.repeat(32), proofs: [] }] })),    // names a node the round's census holds
  broken: () => { throw new Error('the connection broke off'); },
};
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r)); };

/** `first`: the answers that come at once, in the seats' order; null: that seat answers when the test calls answer(i, kind), or never. */
async function check(first) {
  mock.timers.enable({ apis: ['setTimeout'] });
  const open = new Map(), out = { got: null };
  const fetcher = (url) => new Promise((resolve, reject) => {
    const i = Number(new URL(url).host.slice(1));
    const answer = (kind) => { try { resolve(ANSWERS[kind]()); } catch (e) { reject(e); } };
    if (first[i]) answer(first[i]); else open.set(i, answer);
  });
  absenceFor(contract, first.map((_, i) => `https://s${i}`), { fetcher, headers: HEADERS, firstHeight: 0, entries: [{ pubkey: LIVE, bondSats: 1n }], bond: {}, verify: () => true })
    .then((got) => { out.got = got; });
  await settle();
  return { out, answer: async (i, kind) => { open.get(i)(kind); await settle(); }, pass: async (ms) => { mock.timers.tick(ms); await settle(); }, end: () => mock.timers.reset() };
}

for (const silent of [1, 2]) test(`#5195: ${silent} silent of 14 seats: the check ends with the grace, and what it read is not kept as whole`, async () => {
  const c = await check([...Array(silent).fill(null), ...Array(14 - silent).fill('none')]);
  try {
    await c.pass(COMPARE_GRACE_MS - 1);
    assert.equal(c.out.got, null, 'the other seats get the grace');
    await c.pass(1);
    assert.deepEqual(c.out.got, { ok: true, absent: [], refused: [], partial: true });
  } finally { c.end(); }
});

test('#5195: a claim that stands is taken with the grace', async () => {
  const c = await check([null, 'fails', 'stands', 'stands']);
  try {
    await c.pass(COMPARE_GRACE_MS);
    assert.deepEqual([c.out.got?.ok, c.out.got?.from], [true, 'https://s2']);
  } finally { c.end(); }
});

test('#5195: no refusal before the last seat had its time: the late one alone holds the claim that stands', async () => {
  const c = await check(['fails', 'fails', 'broken', null]);
  try {
    await c.pass(COMPARE_GRACE_MS);
    assert.equal(c.out.got, null, 'judged without the late seat');
    await c.answer(3, 'stands');
    assert.deepEqual([c.out.got?.ok, c.out.got?.from], [true, 'https://s3']);
  } finally { c.end(); }
});

test('#4642, #5195: whoever is late, the round stands or is refused as when every seat is waited for', async () => {
  const kinds = Object.keys(ANSWERS);
  let refusals = 0;
  for (let n = 0; n < 8 ** 3; n++) {
    const seats = [n % 8, (n >> 3) % 8, n >> 6].map((x) => ({ kind: kinds[x % 4], late: x >= 4 }));
    const c = await check(seats.map((s) => (s.late ? null : s.kind)));
    try {
      await c.pass(COMPARE_GRACE_MS);
      if (!c.out.got) for (const [i, s] of seats.entries()) if (s.late) await c.answer(i, s.kind);
      const has = (kind) => seats.some((s) => s.kind === kind);
      const stands = has('stands') || has('none') || !has('fails');
      assert.equal(c.out.got?.ok, stands, JSON.stringify(seats));
      if (!stands) refusals++;
      const read = seats.every((s) => s.kind !== 'broken');
      if (!read && c.out.got.ok && !has('stands')) assert.equal(c.out.got.partial, true, JSON.stringify(seats));
    } finally { c.end(); }
  }
  assert.ok(refusals > 0);
});
