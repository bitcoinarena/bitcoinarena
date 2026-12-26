// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5195: at each committee check of a round that drops absent nodes the page asks every seat for the absent claim, and one silent seat
// of 14 held it for the whole 8 s an answer is allowed. The verdict must not change: only the wait for a seat that cannot change it ends.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { absenceFor, keptAbsenceFor, COMPARE_GRACE_MS } from '../src/committee.js';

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
async function check(first, { read = absenceFor, of = contract } = {}) {
  mock.timers.enable({ apis: ['setTimeout'] });
  const open = new Map(), out = { got: null, asked: 0 };
  const fetcher = (url) => new Promise((resolve, reject) => {
    out.asked++;
    const i = Number(new URL(url).host.slice(1));
    const answer = (kind) => { try { resolve(ANSWERS[kind]()); } catch (e) { reject(e); } };
    if (first[i]) answer(first[i]); else open.set(i, answer);
  });
  read(of, first.map((_, i) => `https://s${i}`), { fetcher, headers: HEADERS, firstHeight: 0, entries: [{ pubkey: LIVE, bondSats: 1n }], bond: {}, verify: () => true })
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

const FOURTEEN = [...Array(13).fill('none'), null];
/** One check of `of` whose last seat answers `late` 600 ms in, or never; then how many seats the next check of the same census root asks. */
async function askedAgain(of, late, first = FOURTEEN) {
  const one = await check(first, { read: keptAbsenceFor, of });
  try {
    await one.pass(COMPARE_GRACE_MS);
    assert.deepEqual([one.out.got?.ok, one.out.got?.partial], [true, true], 'the verdict did not wait for the late seat');
    await one.pass(200);
    if (late) await one.answer(13, late); else await one.pass(8000);
  } finally { one.end(); }
  const two = await check(Array(14).fill('none'), { read: keptAbsenceFor, of });
  try { await two.pass(COMPARE_GRACE_MS); assert.equal(two.out.got?.ok, true); return two.out.asked; } finally { two.end(); }
}
const rootOf = (n) => ({ ...contract, censusRoot: new Uint8Array(32).fill(n) });

test('#5195: a seat 600 ms late does not have every seat asked again at the next check', async () => {
  assert.equal(await askedAgain(rootOf(21), 'none'), 0);
  assert.equal(await askedAgain(rootOf(22), 'fails', ['fails', ...FOURTEEN.slice(1)]), 0, 'the late claim is one already checked');
});

test('#4642, #5195: a late claim, a late answer that breaks off and a seat that never answers are not kept as "no claim"', async () => {
  for (const [n, late] of [[31, 'stands'], [32, 'fails'], [33, 'broken'], [34, null]]) assert.equal(await askedAgain(rootOf(n), late), 14, String(late));
});

test('#4642, #5195: a claim that comes while another seat\'s claim is checked is not taken as seen: nothing is kept as "no claim"', async () => {
  const of = rootOf(51), nodes = ['https://s0', 'https://s1', 'https://s2'], held = {};
  const failing = () => new Response(JSON.stringify({ claims: [{ node: '07'.repeat(32), proofs: [] }], contracts: { ['ab'.repeat(32)]: '00' } }));
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    let got = null;
    keptAbsenceFor(of, nodes, { headers: HEADERS, firstHeight: 0, entries: [{ pubkey: LIVE, bondSats: 1n }], bond: {}, verify: () => true, fetcher: async (url) => {
      const u = new URL(url);
      if (u.pathname.endsWith('/census')) return held.census ? ANSWERS.none() : new Promise((r) => { held.census = r; });
      return u.host === 's0' ? failing() : u.host === 's1' ? ANSWERS.none() : new Promise((r) => { held.late = r; });
    } }).then((g) => { got = g; });
    await settle();
    mock.timers.tick(COMPARE_GRACE_MS); await settle();
    assert.ok(held.census && !got, 'the first claim is not being checked: this case proves nothing');
    held.late(ANSWERS.stands()); await settle();
    held.census(ANSWERS.none()); await settle();
    assert.deepEqual([got?.ok, got?.partial], [true, true]);
  } finally { mock.timers.reset(); }
  const two = await check(['none', 'none', 'none'], { read: keptAbsenceFor, of });
  try { assert.equal(two.out.asked, 3); } finally { two.end(); }
});

test('#5195: a late "no claim" does not take the place of an answer kept meanwhile', async () => {
  const of = rootOf(41), slow = await check(FOURTEEN, { read: keptAbsenceFor, of });
  try {
    await slow.pass(COMPARE_GRACE_MS);
    let got = null;
    keptAbsenceFor(of, ['https://a', 'https://b'], { fetcher: async () => ANSWERS.stands(), headers: HEADERS, firstHeight: 0, entries: [{ pubkey: LIVE, bondSats: 1n }], bond: {}, verify: () => true }).then((g) => { got = g; });
    await settle();
    assert.equal(got?.from, 'https://a');
    await slow.answer(13, 'none');
  } finally { slow.end(); }
  assert.equal((await keptAbsenceFor(of, [], {})).from, 'https://a');
});
