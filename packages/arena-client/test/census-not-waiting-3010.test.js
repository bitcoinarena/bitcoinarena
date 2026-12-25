// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3010 (feedback #348): an RPS tap with 7-9 s left was "too late" - the census was asked of the seats one after another, each read
// allowed 30 s, so a slow seat early in the list held the tap. Then every seat was asked at once, and every answer took its share of the player's
// link (kanban #5985). Now three seats are asked, and more only when those fail or fall behind; still two providers are required, and with
// fewer the census is for looking only, as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evidenceFor, CENSUS_HEDGE_MS } from '../src/committee.js';
import { sharedLink, withClock } from './shared-link.mjs';

const contract = { censusRoot: new Uint8Array(32).fill(0x31) };
const nodes = ['https://h/guardian-1', 'https://h/guardian-2', 'https://h/guardian-3', 'https://h/fed2-7'];
const inListOrder = (list) => list;
const entries = [{ txid: 'aa'.repeat(32), vout: 0 }];
const fetcherWith = (slow, never = new Set()) => async (url, opts) => {
  const node = nodes.find((n) => url.startsWith(n));
  opts.signal.throwIfAborted();
  if (never.has(node)) return new Promise((_, rej) => opts.signal.addEventListener('abort', () => rej(new Error('signal timed out'))));
  if (slow.has(node)) await new Promise((r) => setTimeout(r, 3000));
  return new Response(JSON.stringify({ entries }), { status: 200 });
};

test('#3010: a slow first seat does not hold the census - two other seats answer and it is taken after one look', async () => {
  const t0 = Date.now();
  const e = await evidenceFor('b1'.repeat(32), { censusRoot: new Uint8Array(32).fill(0x41) }, nodes, { fetcher: fetcherWith(new Set(['https://h/guardian-1', 'https://h/guardian-2'])), order: inListOrder });
  const ms = Date.now() - t0;
  assert.equal(e.ok, true);
  assert.deepEqual(e.fromNodes.sort(), ['https://h/fed2-7', 'https://h/guardian-3']);
  assert.ok(ms < CENSUS_HEDGE_MS + 1000, `waited ${ms} ms on the slow seats`);
});

test('#3010: still two providers required - with one answering (the rest never), it is for looking only', async () => {
  const never = new Set(['https://h/guardian-2', 'https://h/guardian-3', 'https://h/fed2-7']);
  const ac = new AbortController(); setTimeout(() => ac.abort(), 200);
  const f = fetcherWith(new Set(), never);
  const e = await evidenceFor('b2'.repeat(32), { censusRoot: new Uint8Array(32).fill(0x42) }, nodes, { fetcher: (u, o) => f(u, { ...o, signal: ac.signal }), order: inListOrder });
  assert.equal(e.ok, false);
  assert.equal(e.lookOnly, true);
});

// On a clock the test drives: `kinds` are the seats in the order they are asked, all behind one link.
const LIST = Array.from({ length: 60 }, (_, i) => ({ txid: String(i).padStart(64, '0'), vout: 0, pad: 'x'.repeat(900) }));
const bodyOf = (list) => Buffer.from(JSON.stringify({ entries: list }));
const GOOD = { body: bodyOf(LIST) }, SILENT = { silent: true }, REFUSES = { status: 404, body: Buffer.from('no') }, JUNK = { body: Buffer.from('<html>') };
let roots = 0;
/** `order: null`: the order the page itself takes. `deaf`: a fetcher that does not hear when a read is given up. */
async function read(kinds, { rate = 1e6, latency = 50, order = inListOrder, nodes, deaf = false, ...more } = {}) {
  const urls = kinds.map((_, i) => `https://s${i}.example`);
  const link = sharedLink(Object.fromEntries(kinds.map((k, i) => [`s${i}.example`, k])), { rate, latency });
  return withClock(async () => {
    const { ms, value } = await link.run(evidenceFor('b3'.repeat(32), { censusRoot: new Uint8Array(32).fill(0x80 + roots++) }, nodes || urls, { fetcher: deaf ? (url) => link.fetcher(url) : link.fetcher, ...(order && { order }), ...more }));
    const taken = (value.fromNodes || []).map((u) => new URL(u).host.split('.')[0]).sort();
    return { ms, got: value, taken, asked: link.asked.map((a) => a.host.split('.')[0]), ...link.stats };
  });
}
const many = (n, kind = GOOD) => Array(n).fill(kind);

test('#5985: of 14 healthy seats three are asked, not every one, and the third answer is dropped once two are in', async () => {
  const r = await read([...many(2), { ...GOOD, slow: 100e3 }, ...many(11)]);
  assert.equal(r.got.ok, true);
  assert.deepEqual(r.asked, ['s0', 's1', 's2']);
  assert.deepEqual(r.taken, ['s0', 's1']);
  assert.ok(r.sent < 3 * GOOD.body.length, `${r.sent} bytes came over the link`);
  assert.equal(r.aborted, 1);
});

test('#5985: a caller that names three providers gets three', async () => {
  const r = await read(many(14), { providers: 3 });
  assert.equal(r.got.lists.length, 3);
  assert.equal(r.asked.length, 4);
});

test('#5985: the seats asked first are not the same ones for every read', async () => {
  const first = new Set();
  for (let i = 0; i < 60; i++) for (const s of (await read(many(6), { order: null, latency: 10, rate: 1e8 })).asked) first.add(s);
  assert.equal(first.size, 6);
});

test('#5985: seats that refuse, answer junk or break off are replaced without waiting for a look', async () => {
  for (const [name, bad] of Object.entries({ refuses: REFUSES, junk: JUNK, 'breaks off': { ...GOOD, cutAt: 20000 } })) {
    const r = await read([bad, bad, ...many(12)]);
    assert.equal(r.got.ok, true, name);
    assert.equal(r.got.entries.length, LIST.length, name);
    assert.ok(r.ms < CENSUS_HEDGE_MS, `${name}: ${r.ms} ms`);
  }
  const last = await read([...many(12, REFUSES), ...many(2)]);
  assert.deepEqual(last.taken, ['s12', 's13']);
  assert.ok(last.ms < CENSUS_HEDGE_MS, `the last two seats were reached after ${last.ms} ms`);
});

test('#3010, #5985: silent or dripping seats asked first cost at most two looks', async () => {
  const healthy = (await read(many(14))).ms;
  const cases = [['three silent', many(3, SILENT), 1], ['three that start and then drip', many(3, { ...GOOD, slow: 1e3 }), 1],
    ['three alike and slow', many(3, { ...GOOD, slow: 5e3 }), 2],
    ['three at a third of the pace', many(3, { ...GOOD, slow: 15e3 }), 2], ['six silent', many(6, SILENT), 2]];
  for (const [name, slow, looks] of cases) {
    const r = await read([...slow, ...many(14 - slow.length)]);
    assert.equal(r.got.ok, true, name);
    assert.ok(r.taken.every((s) => Number(s.slice(1)) >= slow.length), `${name}: took ${r.taken}`);
    assert.ok(r.ms <= looks * CENSUS_HEDGE_MS + 3 * healthy, `${name}: ${r.ms} ms, healthy ${healthy} ms`);
  }
  const one = await read([SILENT, ...many(13)]);
  assert.ok(one.ms < CENSUS_HEDGE_MS, `one silent seat cost ${one.ms} ms`);
});

test('#5985: on a slow link one seat is tried in the place of another, so the link carries four answers and not one more at each look', async () => {
  const r = await read(many(14), { rate: 20e3 });
  assert.equal(r.got.ok, true);
  assert.ok(r.asked.length > 5, 'several looks came');
  assert.ok(r.sent <= 4 * GOOD.body.length, `${(r.sent / GOOD.body.length).toFixed(2)} lists came over the link`);
});

test('#5985: however many seats asked first are slow alike, the healthy ones are reached', async () => {
  const slow = { body: bodyOf([...LIST, ...LIST, ...LIST, ...LIST]), slow: 5e3 };
  for (const [n, of, looks] of [[3, 14, 2], [4, 14, 3], [5, 14, 4], [12, 14, 11], [38, 41, 16]]) {
    const r = await read([...many(n, slow), ...many(of - n)]);
    assert.equal(r.got.ok, true, `${n} of ${of}: ${r.got.why}`);
    assert.ok(r.taken.every((s) => Number(s.slice(1)) >= n), `${n} of ${of}: took ${r.taken}`);
    assert.ok(r.ms <= looks * CENSUS_HEDGE_MS + 1000, `${n} of ${of}: ${r.ms} ms`);
  }
});

test('#5985: seats that need longer than one look to begin are waited for, not given up one after another', async () => {
  const drips = { body: bodyOf([...LIST, ...LIST, ...LIST, ...LIST]), slow: 5e3 }, late = { ...GOOD, after: 2000 };
  for (const [name, first] of [['three dripping', many(3, drips)], ['two dripping, one silent', [drips, drips, SILENT]]]) {
    const r = await read([...first, ...many(11, late)]);
    assert.equal(r.got.ok, true, `${name}: ${r.got.why}`);
    assert.ok(r.ms <= 4 * CENSUS_HEDGE_MS, `${name}: ${r.ms} ms`);
  }
});

test('#5985: a seat whose place another took is not counted as a refusal, and is asked again when it is needed', async () => {
  const later = { ...GOOD, slow: 8e3 }, breaks = { ...GOOD, slow: 8e3, cutAt: 40e3 };
  const r = await read([breaks, breaks, breaks, later, later]);
  assert.equal(r.got.ok, true, r.got.why);
  assert.deepEqual(r.taken, ['s3', 's4']);
  assert.ok(r.got.refused.every((why) => /broke off/.test(why)), r.got.refused.join('; '));
});

test('#1333, #5985: a seat given up and asked again is one provider, also when both its answers come', async () => {
  const breaks = { ...GOOD, slow: 8e3, cutAt: 40e3 };
  const r = await read([breaks, breaks, breaks, { ...GOOD, slow: 8e3 }, { ...GOOD, slow: 1e3, cutAt: 20e3 }], { deaf: true });
  assert.ok(r.asked.filter((s) => s === 's3').length > 1, 'the seat was not asked twice: this case proves nothing');
  assert.deepEqual([r.got.ok, r.got.lookOnly], [false, true]);
});

test('#1333, #5985: with fewer than two usable lists every seat was asked, and it is for looking only', async () => {
  const one = await read([...many(5, REFUSES), GOOD, JUNK]);
  assert.deepEqual([one.got.ok, one.got.lookOnly, one.got.entries.length, new Set(one.asked).size], [false, true, LIST.length, 7]);
  assert.match(one.got.why, /^only 1 provider handed over the census - a bond list one provider serves alone is enough to look, not to lock \(/);
  const none = await read([REFUSES, ...many(6, SILENT)]);
  assert.match(none.got.why, /^no node handed over the census: /);
  assert.equal(none.got.why.split('; ').length, 7);
  assert.ok(none.ms <= 30010, `refused after ${none.ms} ms`);
  const twice = await read([GOOD], { nodes: ['https://s0.example', 'https://s0.example/'] });
  assert.deepEqual([twice.got.lookOnly, twice.asked.length], [true, 1]);
  const skipped = await read(many(3), { skip: new Set(['https://s0.example']) });
  assert.deepEqual(skipped.taken, ['s1', 's2']);
});

test('#1333, #5985: a bond one of the two lists leaves out is in the union', async () => {
  const r = await read([{ body: bodyOf(LIST.slice(1)) }, ...many(13)]);
  assert.deepEqual([r.got.lists.map((l) => l.length).sort(), r.got.entries.length], [[LIST.length - 1, LIST.length], LIST.length]);
});
