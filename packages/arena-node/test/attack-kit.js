// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE ATTACK KIT (kanban #7571): what a review would send at a change, as named cases, before the review. No server, socket or clock.
//
// You give it a small world of your own:
//   world()       a fresh instance of the code under test, sync or async: { hand(msg, from, how), read(), work?(), each?() }
//                 hand  gives it one message `from` sent. It does not throw: catch the refusals your code throws. It encodes the message where the
//                       code reads bytes, and drops what the door in front of the code drops (a size limit of the route).
//                 read  the state that counts, after running whatever has to run. Small plain values, compared exactly.
//                 work  counts so far, e.g. { checks, reads, bytes }: totals, or the dearest tick or post where the code's limit is one for each.
//                 each  the state at each honest seat, where the world has several.
//                 how   { address: 1 } the sender's second address; { to: 0 | 1 } which half of the honest seats gets it. Ignore what you do not model.
//   say(from, n)  what `from` honestly says. n = 0 is the example, n > 0 another honest one (a new variant, a second version).
// Each family returns [{ name, run }]:  for (const c of voiceCases({ ... })) test(c.name, c.run);
// Each case builds its worlds anew, a voice case some 4 for each liar and field. Where one takes seconds, name few `liars` or filter the cases by name.
//
// WHICH FAMILY
//   sizeCases   a message from outside gets a new door, parser, list or kept row. `budget` is what the largest honest message may cost.
//     sizeCases({ world, say: () => ({ names: ['ab12'] }), budget: { checks: 8, reads: 8, bytes: 4096 } })
//               Take the budget from a limit the code names, or from a run of the honest message, and write down which.
//   voiceCases  something is decided by what seats say: a vote, a peer's list, a signature. `may` of them may lie.
//               `twice` with may: 2 is two liars, one of them counted twice; with may: 1 a red says that the second address counts.
//     voiceCases({ world, say: (seat) => signed(seat), seats: [0, 1, 2, 3, 4, 5, 6], may: 2, twice: true, versions: true })
//   lateCases   state is built from events a seat can miss or get late. Give the hooks your code has: restart, wipe (a lost store).
//     lateCases({ world, say, seats, restart: (w) => w.restart() })
// `quiet: true`, in any family: the honest message need not change the state (your change says no one's word decides).
import assert from 'node:assert/strict';

/** Every field of a message; the first row of a list stands for all of them. */
function* fields(v, path = []) {
  if (Array.isArray(v)) { yield { path, list: v }; if (v.length) yield* fields(v[0], [...path, 0]); } else if (v !== null && typeof v === 'object' && !ArrayBuffer.isView(v)) {
    for (const k of Object.keys(v)) yield* fields(v[k], [...path, k]);
  } else yield { path, leaf: v };
}
const get = (v, path) => path.reduce((x, k) => x?.[k], v);
function set(v, [k, ...rest], x) {
  if (k === undefined) return x;
  const copy = Array.isArray(v) ? [...v] : { ...v };
  copy[k] = set(copy[k], rest, x);
  return copy;
}
const named = (path) => path.join('.') || 'the message';

const HEX = '0123456789abcdef';
/** The k-th wrong value of a field, of its own type and, where it can, its own size. A hex string stays one. */
function alter(x, k = 0) {
  if (typeof x === 'string') {
    if (!x) return `x${k}`;
    const i = k % x.length, was = HEX.indexOf(x[i]), step = 1 + (Math.floor(k / x.length) % 15);
    return x.slice(0, i) + HEX[(was < 0 ? step - 1 : was + step) % 16] + x.slice(i + 1);
  }
  if (ArrayBuffer.isView(x)) { if (!x.length) return Uint8Array.of(k + 1); const b = x.constructor.from(x); b[k % b.length] ^= 1 + (Math.floor(k / b.length) % 255); return b; }
  if (typeof x === 'number') return x + 1 + k;
  if (typeof x === 'bigint') return x + 1n + BigInt(k);
  if (typeof x === 'boolean') return !x;
  return x;
}
const wrongOnes = (msg) => [...fields(msg)].filter((f) => 'leaf' in f && alter(f.leaf) !== f.leaf).map((f) => [`another ${named(f.path)}`, set(msg, f.path, alter(f.leaf))]);
/** A row that is not this one: one field of it altered, another field and another value for each k. */
function junk(row, k) {
  const leaves = [...fields(row)].filter((f) => 'leaf' in f && alter(f.leaf) !== f.leaf);
  if (!leaves.length) return row;
  const f = leaves[k % leaves.length];
  return set(row, f.path, alter(f.leaf, k));
}
const longText = (x, n) => (typeof x === 'string' ? (x || 'a').repeat(Math.ceil(n / (x.length || 1))).slice(0, n) : x.constructor.from({ length: n }, (_, i) => x[i % x.length] ?? 0));
const nested = (x, depth) => { let v = x; for (let i = 0; i < depth; i++) v = [v]; return v; };

async function fresh(world, messages) {
  const w = await world();
  for (const [msg, from, how] of messages) await w.hand(msg, from, how);
  return w;
}
const stateAfter = async (world, messages) => (await fresh(world, messages)).read();
function within(now, before, budget) {
  for (const [name, most] of Object.entries(budget)) {
    assert.ok(now && name in now, `world.work() reports no ${name}`);
    const used = now[name] - (before[name] || 0);
    assert.ok(used <= most, `${name}: ${used} spent, the budget is ${most}`);
  }
}

/** A list that names nothing, and one with wrong rows after the true ones. */
const wrongLists = (msg) => [...fields(msg)].filter((f) => f.list?.length).flatMap((f) => [
  [`an empty ${named(f.path)}`, set(msg, f.path, [])],
  [`wrong rows in ${named(f.path)}`, set(msg, f.path, [...f.list, ...Array.from({ length: 8 }, (_, k) => junk(f.list[0], k + 1))])],
]);

/**
 * SIZE AND COST. `stranger` is who sends the hostile ones (a door that limits by sender needs another one than `from`), `rows` the honest most
 * of a list, `text` and `depth` what a hostile field gets, `times` how often a repeated one comes. `largest` the largest honest message, where
 * filling each list with the rows of say(from, 1..rows) does not make it.
 */
export function sizeCases({ world, say, budget, from = 0, stranger = from, rows = 64, text = 1 << 18, depth = 2000, times = 32, largest = null, quiet = false }) {
  const honest = say(from, 0), all = [...fields(honest)], lists = all.filter((f) => f.list?.length), leaves = all.filter((f) => 'leaf' in f);
  const honestState = async () => {
    const state = await stateAfter(world, [[honest, from]]);
    if (!quiet) assert.notDeepStrictEqual(state, await stateAfter(world, []), 'the honest message changes nothing here, so no case would mean anything');
    return state;
  };
  const cost = async (messages, sender) => {
    const w = await world(), before = { ...w.work?.() };
    for (const msg of messages) await w.hand(msg, sender);
    const state = await w.read();
    within(w.work?.(), before, budget);
    return { w, state };
  };
  // the hostile messages stay in budget, and the honest one after them still counts
  const hostile = (name, messages) => ({ name: `size: ${name}`, run: async () => {
    const want = await honestState(), { w } = await cost(messages(), stranger);
    await w.hand(honest, from);
    assert.deepStrictEqual(await w.read(), want, 'after the hostile messages the honest one no longer gives the honest state');
  } });
  const full = largest || (lists.length ? () => lists.reduce((msg, f) => set(msg, f.path, Array.from({ length: rows }, (_, k) => get(say(from, k), f.path)?.[0] ?? f.list[0])), honest) : null);
  return [
    ...(full ? [{ name: 'size: the largest honest one is taken', run: async () => {
      const { state } = await cost([full()], from);
      if (!quiet) assert.notDeepStrictEqual(state, await stateAfter(world, []), 'the largest honest message was not taken');
    } }] : []),
    ...lists.flatMap((f) => [
      hostile(`too many rows in ${named(f.path)}`, () => [set(honest, f.path, [...f.list, ...Array.from({ length: rows * 16 }, (_, k) => junk(f.list[0], k + 1))])]),
      hostile(`equal rows in ${named(f.path)}`, () => [set(honest, f.path, Array.from({ length: rows * 16 }, () => f.list[0]))]),
    ]),
    ...leaves.filter((f) => typeof f.leaf === 'string' || ArrayBuffer.isView(f.leaf)).map((f) => hostile(`a long text in ${named(f.path)}`, () => [set(honest, f.path, longText(f.leaf, text))])),
    ...leaves.filter((f) => typeof f.leaf === 'string').map((f) => hostile(`a run of escapes in ${named(f.path)}`, () => [set(honest, f.path, longText('\\"\n', text))])),
    ...leaves.filter((f) => typeof f.leaf === 'string').map((f) => hostile(`a run of short lines in ${named(f.path)}`, () => [set(honest, f.path, longText('a\n', text))])),   // escapes with text between them and no quote
    ...all.filter((f) => f.path.length).map((f) => hostile(`deep nesting in ${named(f.path)}`, () => [set(honest, f.path, nested(get(honest, f.path), depth))])),
    hostile('the same message again and again', () => Array.from({ length: times }, () => honest)),
    hostile('a wrong one each time', () => Array.from({ length: times }, (_, k) => junk(honest, k))),
    { name: 'size: another honest one each time', run: async () => { await cost(Array.from({ length: times }, (_, k) => say(from, k + 1)), from); } },
  ];
}

/**
 * VOICES. The state follows the honest seats. `may` of `seats` may lie (7 seats: 2), each of `liars` is tried as a liar. `lie(seat)` a lie your
 * code can be told beside the altered fields. `twice`: the world models a sender's second address. `versions`: say(seat, 1) is a second thing
 * that seat may sign.
 */
export function voiceCases({ world, say, seats, may = Math.floor((seats.length - 1) / 3), liars = seats, lie = null, twice = false, versions = false, quiet = false }) {
  const lies = (seat) => [...(lie ? [['the named lie', lie(seat)]] : []), ...wrongOnes(say(seat, 0)), ...wrongLists(say(seat, 0))];
  const honest = (who) => who.map((seat) => [say(seat, 0), seat]);
  const honestState = async () => {
    const state = await stateAfter(world, honest(seats));
    if (!quiet) assert.notDeepStrictEqual(state, await stateAfter(world, []), 'the honest messages change nothing here, so no case would mean anything');
    return state;
  };
  /** `k` liars together, from each place in `liars`, telling the same kind of lie, before and after the honest ones. `again`: the first of them from its second address too. */
  const lying = async (k, again = false) => {
    const want = await honestState();
    for (let i = 0; i < liars.length; i++) {
      const who = Array.from({ length: k }, (_, j) => liars[(i + j) % liars.length]), others = honest(seats.filter((s) => !who.includes(s)));
      for (let n = 0; n < lies(who[0]).length; n++) {
        const told = who.flatMap((seat, j) => (again && j === 0 ? [0, 1] : [0]).map((address) => [lies(seat)[n][1], seat, { address }]));
        for (const [order, messages] of [['first', [...told, ...others]], ['last', [...others, ...told]]]) {
          assert.deepStrictEqual(await stateAfter(world, messages), want, `seat ${who.join(', ')} telling ${lies(who[0])[n][0]} ${order} moved the state`);
        }
      }
    }
  };
  return [
    { name: 'voices: one liar', run: () => lying(1) },
    ...(may > 1 ? [{ name: 'voices: a minority of liars', run: () => lying(may) }] : []),
    // as many liars as may lie, and one of them counted twice is one voice more than that
    ...(twice ? [{ name: 'voices: one liar under two addresses', run: () => lying(Math.max(may, 1), true) }] : []),
    ...(versions ? [{ name: 'voices: a member with two versions', run: async () => {
      for (const seat of liars) {
        const others = honest(seats.filter((s) => s !== seat));
        const one = [say(seat, 0), seat], two = [say(seat, 1), seat];
        assert.deepStrictEqual(await stateAfter(world, [...others, one, two]), await stateAfter(world, [...others, two, one]), `the order of seat ${seat}'s two versions decides`);
        const w = await fresh(world, [...others, [...one, { to: 0 }], [...two, { to: 1 }]]);
        await w.read();
        const each = await w.each?.();
        if (each) each.forEach((state) => assert.deepStrictEqual(state, each[0], `seat ${seat} showed each half another version, and the honest seats differ`));
      }
    } }] : []),
  ];
}

/**
 * THE LATE SEAT. The same `events` ([[msg, from]], else one say(seat, 0) of each seat) end at the same state however a seat comes to them.
 * `restart(w)` drops what is in memory, `wipe(w)` the store too.
 */
export function lateCases({ world, say, seats, events = null, restart, wipe, quiet = false }) {
  const all = events || seats.map((seat) => [say(seat, 0), seat]);
  /** A seat that is up reads after each event, as it comes. */
  const live = async (w, some) => { for (const [msg, from] of some) { await w.hand(msg, from); await w.read(); } return w; };
  const honestState = async () => {
    const state = await (await live(await world(), all)).read();
    if (!quiet) assert.notDeepStrictEqual(state, await stateAfter(world, []), 'the events change nothing here, so no case would mean anything');
    return state;
  };
  const sameAfter = async (w, what) => assert.deepStrictEqual(await w.read(), await honestState(), what);
  /** The first `k` events, a step of the caller's, then `rest`. */
  const broken = async (k, step, rest) => {
    const w = await live(await world(), all.slice(0, k));
    await step(w);
    return live(w, rest);
  };
  const splits = [...new Set([1, Math.ceil(all.length / 2), all.length - 1])].filter((k) => k > 0 && k < all.length);
  return [
    { name: 'late: the events in another order', run: async () => {
      for (const order of [[...all].reverse(), [...all.slice(all.length >> 1), ...all.slice(0, all.length >> 1)]]) await sameAfter(await live(await world(), order), 'the order of the events decides');
    } },
    { name: 'late: every event twice', run: async () => sameAfter(await live(await world(), all.flatMap((e) => [e, e])), 'an event that came twice counted twice') },
    ...(restart ? [{ name: 'late: a restart between two steps', run: async () => {
      for (const k of splits) await sameAfter(await broken(k, restart, all.slice(k)), `a restart after ${k} events lost something`);
    } }] : []),
    ...(wipe ? [{ name: 'late: a seat that starts empty', run: async () => {
      for (const k of [...splits, all.length]) await sameAfter(await broken(k, wipe, [...all.slice(k), ...all]), `a store lost after ${k} events does not come back`);
    } }] : []),
  ];
}
