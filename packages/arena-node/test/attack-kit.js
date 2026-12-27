// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE ATTACK KIT (kanban #7571): what a review would send at a change, as named cases, before the review. No server, socket or clock.
//
// You give it a small world of your own:
//   world()       a fresh instance of the code under test, sync or async: { hand(msg, from, how), read(), work?(), took?(), each?() }
//                 hand  gives it one message `from` sent. It does not throw: catch the refusals your code throws. It encodes the message where the
//                       code reads bytes, and drops what the door in front of the code drops (a size limit of the route).
//                 read  the state that counts, after running whatever has to run. Small plain values (null, numbers, texts, lists, plain
//                       objects), copied and compared exactly. Never undefined.
//                 work  counts so far. First the dearest post or tick, { dearest: 9 }: most limits are one for each. A total, { checks: 40 }, only where the code
//                       limits the sum: 32 cheap wrong messages, each refused as it should be, go over a total made for one.
//                       It counts what the code does (a check, a row, a read), never that hand() ran: a hand that fails would then look like work.
//                 took  true once the code has worked on an honest message, by what the code shows (its answer, a row), not by hand() having run.
//                 each  the state at each honest seat, where the world has several.
//                 how   { address: 1 } the sender's second address; { to: 0 | 1 } which half of the honest seats gets it. Ignore what you do not model.
//                 Worlds share nothing, not even a cache the code keeps in its module: empty it in world(), or give each world names of its own.
//   say(from, n)  what `from` honestly says. n = 0 is the example, n > 0 another honest one (a new variant, a second version).
// Each family returns [{ name, run }]:  for (const c of voiceCases({ ... })) test(c.name, c.run);
// Each case builds its worlds anew, a voice case some 4 for each liar and field. Where one takes seconds, name few `liars` or filter the cases by name.
//
// WHICH FAMILY
//   sizeCases   a message from outside gets a new door, parser, list or kept row. `budget` is what the largest honest message may cost.
//     sizeCases({ world, say: (from, n) => ({ names: [`ab${n}`], sig }), budget: { dearest: 1, kept: 4096 } })
//               1. A budget for each thing work() counts, from a limit the code names or from a run of the honest message: write down which.
//               2. `kept`, always: the kit counts it, the longest text or bytes one entry of a Map or Set took. A store's rows you count in work().
//               3. say(from, n) differs for each n in every part a sender may choose (a time, a reason, a list), each honest. The kit then sends new ones
//                  with a wrong signature too, for each field with `sig` in its name.
//               4. `largest`, a message or a function that makes one. Without it the kit fills the lists itself: a signed message then no longer fits
//                  its signature, and "the largest honest one is taken" is a false red. Give a signed one, or one with a limit across its lists.
//   voiceCases  something is decided by what seats say: a vote, a peer's list, a signature. `may` of them may lie.
//               `twice` with may: 2 is two liars, one of them counted twice; with may: 1 a red says that the second address counts.
//     voiceCases({ world, say: (seat) => signed(seat), seats: [0, 1, 2, 3, 4, 5, 6], may: 2, twice: true, versions: true })
//   lateCases   state is built from events a seat can miss or get late. Give the hooks your code has: restart, wipe (a lost store).
//     lateCases({ world, say, seats, restart: (w) => w.restart() })
// `quiet: true`, in any family: the honest message need not change the state (your change says no one's word decides). The world then proves that the
// message was worked on, by took(), or by a work() above that of a world which was handed nothing. A case without that proof is red.
import assert from 'node:assert/strict';

/** A world whose read() gives a copy: a list that one world hands out and another fills again would compare equal to itself. */
const copying = (world) => async () => {
  const w = await world(), read = w.read.bind(w);
  w.read = async () => { const state = await read(); assert.ok(state !== undefined, 'read() answers nothing'); return structuredClone(state); };
  return w;
};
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

/** The longest text or bytes in what a Map or Set is given: itself, or in plain objects and lists. */
function longestIn(x, depth = 3) {
  if (typeof x === 'string' || ArrayBuffer.isView(x)) return x.length ?? x.byteLength;
  const plain = x !== null && typeof x === 'object' && (Array.isArray(x) || Object.getPrototypeOf(x) === Object.prototype);
  return plain && depth ? Object.values(x).reduce((most, y) => Math.max(most, longestIn(y, depth - 1)), 0) : 0;
}
/** What `run` gives, and the longest text or bytes a Map or Set took while it ran. */
async function keptBy(run) {
  const { set } = Map.prototype, { add } = Set.prototype;
  let kept = 0;
  const note = (...given) => { for (const x of given) kept = Math.max(kept, longestIn(x)); };
  Map.prototype.set = function counted(k, v) { note(k, v); return set.call(this, k, v); };
  Set.prototype.add = function counted(k) { note(k); return add.call(this, k); };
  try { return { result: await run(), kept }; } finally { Map.prototype.set = set; Set.prototype.add = add; }
}

async function fresh(world, messages) {
  const w = await world();
  for (const [msg, from, how] of messages) await w.hand(msg, from, how);
  return w;
}
const stateAfter = async (world, messages) => (await fresh(world, messages)).read();
/**
 * The state of `w`, a world that was handed honest messages, once it is shown that they did something there: the state is another than in a world
 * handed nothing, or (`quiet`) the world says it worked on them.
 */
async function meant(world, w, quiet) {
  const idle = await world(), state = await w.read(), nothing = await idle.read();
  assert.deepStrictEqual(await idle.read(), nothing, 'read() answers otherwise each time, so no case would mean anything');
  if (!quiet) assert.notDeepStrictEqual(state, nothing, 'the honest messages change nothing here, so no case would mean anything');
  else {
    assert.ok(w.took || w.work, 'quiet: the world needs took() or work(), to show that the honest messages were worked on');
    assert.ok(!(await idle.took?.()), 'took() says yes in a world that was handed nothing');
    const now = w.took ? null : w.work(), before = w.took ? null : idle.work();
    assert.ok(w.took ? await w.took() : Object.keys(now).some((k) => now[k] > (before[k] || 0)), 'quiet: nothing shows that the honest messages were worked on, so no case would mean anything');
  }
  return state;
}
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
 * of a list, `text` and `depth` what a hostile field gets, `times` how often a repeated one comes. `largest` the largest honest message (or a
 * function that makes it), where filling each list with the rows of say(from, 1..rows) does not make it.
 */
export function sizeCases({ world, say, budget, from = 0, stranger = from, rows = 64, text = 1 << 18, depth = 2000, times = 32, largest = null, quiet = false }) {
  world = copying(world);
  const honest = say(from, 0), all = [...fields(honest)], lists = all.filter((f) => f.list?.length), leaves = all.filter((f) => 'leaf' in f);
  const honestState = async () => meant(world, await fresh(world, [[honest, from]]), quiet);
  const cost = async (messages, sender) => {
    const w = await world(), before = { ...w.work?.() };
    const { kept } = await keptBy(async () => { for (const msg of messages) await w.hand(msg, sender); await w.read(); });
    within({ kept, ...w.work?.() }, before, budget);
    return w;
  };
  // the hostile messages stay in budget, and the honest one after them still counts
  const hostile = (name, messages) => ({ name: `size: ${name}`, run: async () => {
    const want = await honestState(), w = await cost(messages(), stranger);
    await w.hand(honest, from);
    assert.deepStrictEqual(await w.read(), want, 'after the hostile messages the honest one no longer gives the honest state');
  } });
  const filled = lists.length ? () => lists.reduce((msg, f) => set(msg, f.path, Array.from({ length: rows }, (_, k) => get(say(from, k), f.path)?.[0] ?? f.list[0])), honest) : null, full = typeof largest === 'function' ? largest : largest ? () => largest : filled;
  const signed = leaves.filter((f) => /sig/i.test(f.path.findLast((k) => typeof k === 'string') ?? '') && alter(f.leaf) !== f.leaf);
  return [
    ...(full ? [{ name: 'size: the largest honest one is taken', run: async () => {
      const w = await cost([full()], from);
      await meant(world, w, quiet).catch((e) => { throw new assert.AssertionError({ message: `the largest honest message was not taken${largest ? '' : ' (made by the kit: a signed one must be given as `largest`)'}: ${e.message}` }); });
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
    { name: 'size: another honest one each time', run: async () => { await honestState(); await meant(world, await cost(Array.from({ length: times }, (_, k) => say(from, k + 1)), from), quiet); } },
    ...signed.map((f) => hostile(`another one each time with a wrong ${named(f.path)}`, () => Array.from({ length: times }, (_, k) => { const msg = say(from, k + 1), was = get(msg, f.path); return was === undefined ? msg : set(msg, f.path, alter(was)); }))),
  ];
}

/**
 * VOICES. The state follows the honest seats. `may` of `seats` may lie (7 seats: 2), each of `liars` is tried as a liar. `lie(seat)` a lie your
 * code can be told beside the altered fields. `twice`: the world models a sender's second address. `versions`: say(seat, 1) is a second thing
 * that seat may sign.
 */
export function voiceCases({ world, say, seats, may = Math.floor((seats.length - 1) / 3), liars = seats, lie = null, twice = false, versions = false, quiet = false }) {
  world = copying(world);
  const lies = (seat) => [...(lie ? [['the named lie', lie(seat)]] : []), ...wrongOnes(say(seat, 0)), ...wrongLists(say(seat, 0))];
  const honest = (who) => who.map((seat) => [say(seat, 0), seat]);
  const honestState = async () => {
    assert.ok(liars.length, 'no seat may lie here, so no case would mean anything');
    return meant(world, await fresh(world, honest(seats)), quiet);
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
      await honestState();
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
  world = copying(world);
  const all = events || seats.map((seat) => [say(seat, 0), seat]);
  /** A seat that is up reads after each event, as it comes. */
  const live = async (w, some) => { for (const [msg, from] of some) { await w.hand(msg, from); await w.read(); } return w; };
  const honestState = async () => meant(world, await live(await world(), all), quiet);
  const sameAfter = async (w, what) => assert.deepStrictEqual(await w.read(), await honestState(), what);
  /** The first `k` events, a step of the caller's, then `rest`. */
  const broken = async (k, step, rest) => {
    const w = await live(await world(), all.slice(0, k));
    await step(w);
    return live(w, rest);
  };
  const splits = all.length < 2 ? [all.length] : [...new Set([1, Math.ceil(all.length / 2), all.length - 1])];
  return [
    { name: 'late: the events in another order', run: async () => {
      for (const order of [[...all].reverse(), [...all.slice(all.length >> 1), ...all.slice(0, all.length >> 1)]]) await sameAfter(await live(await world(), order), 'the order of the events decides');
    } },
    { name: 'late: every event twice', run: async () => sameAfter(await live(await world(), all.flatMap((e) => [e, e])), 'an event that came twice counted twice') },
    ...(restart ? [{ name: 'late: a restart between two steps', run: async () => {
      for (const k of splits) await sameAfter(await broken(k, restart, all.slice(k)), `a restart after ${k} events lost something`);
    } }] : []),
    ...(wipe ? [{ name: 'late: a seat that starts empty', run: async () => {
      for (const k of new Set([...splits, all.length])) await sameAfter(await broken(k, wipe, [...all.slice(k), ...all]), `a store lost after ${k} events does not come back`);
    } }] : []),
  ];
}
