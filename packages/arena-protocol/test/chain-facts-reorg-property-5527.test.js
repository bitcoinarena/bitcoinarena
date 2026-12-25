// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
//
// kanban #5527 (review): the kept chain-facts index, rolled back and extended over random reorg sequences, answers every key exactly as
// (a) the plain reader of the same blocks (chainFactsAt on a view that is not an array takes chainFactsRead) and (b) an index built from
// nothing in a fresh copy of the module. Depths around the rollback bound (287, 288, 289), alternating tips, lower heights, duplicates.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toHex } from '../src/hash.js';
import { parseTransaction } from '../src/tx.js';
const { chainFactsAt, chainFactsLineages } = await import(process.env.FACTS_MODULE || '../src/census.js');

const u32 = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, n >>> 24];
const u64 = (n) => [...u32(n), 0, 0, 0, 0];
function rawTx(prevs, values, lock) {
  const script = [0x51];
  const out = [...u32(2), prevs.length];
  for (const p of prevs) out.push(...p.txid, ...u32(p.vout), 0, ...u32(0xffffffff));
  out.push(values.length);
  for (const v of values) out.push(...u64(v), script.length, ...script);
  out.push(...u32(lock));
  return new Uint8Array(out);
}
function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

const FIRST = 5000;
const SEEDS = (process.env.FACTS_SEEDS || '1,2,3,4,5,6,7,8').split(',').map(Number);
const STEPS = Number(process.env.FACTS_STEPS || 60);
let fresh = 0;

function world(seed) {
  const r = rng(seed);
  const int = (n) => Math.floor(r() * n);
  let lock = 1;
  const outs = [];                 // every outpoint ever made, on any branch: { txid (bytes), vout }
  const keys = new Set(['', 'x', 'zz:0', `${'00'.repeat(32)}:0`, `${'00'.repeat(32)}:-0`, `${'00'.repeat(32)}:01`]);
  const raws = [];
  const note = (raw) => {
    const tx = parseTransaction(raw), id = toHex(tx.txid);
    for (let v = 0; v <= tx.outputs.length; v++) { keys.add(`${id}:${v}`); if (v < tx.outputs.length) outs.push({ txid: Array.from(tx.txid), vout: v }); }
    keys.add(`${id}:0${1}`); keys.add(`${id}:1.0`); keys.add(id);
    for (const i of tx.inputs) keys.add(`${toHex(i.previousTxid)}:${i.previousVout}`);
    raws.push(raw);
  };
  const block = (height) => {
    const txs = [];
    const count = 1 + int(3);
    for (let t = 0; t < count; t++) {
      if (raws.length && r() < 0.06) { txs.push(raws[int(raws.length)]); continue; }     // the same bytes again (a txid seen twice)
      const prevs = [];
      const nin = 1 + int(3);
      for (let i = 0; i < nin; i++) {
        if (outs.length && r() < 0.85) { const recent = r() < 0.6 ? outs[outs.length - 1 - int(Math.min(outs.length, 12))] : outs[int(outs.length)]; prevs.push(recent); }
        else prevs.push({ txid: Array.from({ length: 32 }, () => int(256)), vout: int(3) });
      }
      const raw = rawTx(prevs, Array.from({ length: 1 + int(3) }, () => 1 + int(100000)), lock++);
      note(raw); txs.push(raw);
    }
    return { height, transactions: txs };
  };
  const grow = (chain, to, first = FIRST) => { const c = chain.slice(); while (c.length < to) c.push(block(first + c.length)); return c; };
  return { r, int, keys, grow, block };
}

const show = (o) => (o === undefined ? 'undefined' : o === null ? 'null' : typeof o === 'number' ? String(o) : o.txid ? `tx ${toHex(o.txid)}` : `out ${o.value}/${toHex(o.script)}`);
function same(a, b, keys, what) {
  let n = 0;
  for (const k of keys) {
    for (const m of ['createdAt', 'spentAt', 'spentIn', 'outputAt']) {
      const x = a[m].get(k), y = b[m].get(k);
      if (show(x) !== show(y)) assert.fail(`${what}: ${m}.get(${k}) = ${show(x)}, the reference reads ${show(y)}`);
      if (a[m].has(k) !== b[m].has(k)) assert.fail(`${what}: ${m}.has(${k}) = ${a[m].has(k)}, the reference ${b[m].has(k)}`);
      n += 2;
    }
  }
  return n;
}
const plain = (blocks) => ({ [Symbol.iterator]: () => blocks[Symbol.iterator]() });   // not an array: chainFactsAt reads it the plain way

let compared = 0, rollbacks = 0, deeper = 0, queries = 0;
for (const seed of SEEDS) {
  test(`kept index = plain read = fresh index over random reorgs (seed ${seed})`, async () => {
    const w = world(seed);
    let chain = w.grow([], 300 + w.int(30));
    const seen = [chain];
    const DEPTHS = [0, 0, 1, 1, 1, 1, 2, 3, 5, 17, 287, 288, 289, 1, 1, 2];
    for (let step = 0; step < STEPS; step++) {
      const op = w.r();
      if (op < 0.25 && seen.length > 1) chain = seen[seen.length - 1 - w.int(Math.min(4, seen.length))];     // an earlier tip again (alternating views)
      else {
        const d = Math.min(chain.length, DEPTHS[w.int(DEPTHS.length)]);
        const keep = chain.length - d;
        chain = w.grow(chain.slice(0, keep), Math.max(1, keep + (d ? w.int(3) + (w.r() < 0.8 ? d - 1 : 0) : 1 + w.int(3))));
        if (d === 0) { /* extended */ } else if (d <= 288) rollbacks++; else deeper++;
        seen.push(chain);
      }
      const top = FIRST + chain.length - 1;
      const heights = [top, top, top + 5, top - w.int(Math.min(chain.length, 300)), FIRST - 1, FIRST];
      const h = heights[w.int(heights.length)];
      const kept = chainFactsAt(chain, h);
      queries++;
      compared += same(kept, chainFactsAt(plain(chain), h), w.keys, `seed ${seed} step ${step} height ${h - FIRST}/${chain.length}`);
      assert.ok(chainFactsLineages() <= 3);
      if (step % 15 === 14) {
        const mod = await import(`../src/census.js?fresh5527=${++fresh}`);
        compared += same(kept, mod.chainFactsAt(chain, h), w.keys, `seed ${seed} step ${step} against a fresh index`);
        // and the same height read a second time by another round is the same answer
        compared += same(chainFactsAt(chain, h), kept, w.keys, `seed ${seed} step ${step} read twice`);
      }
    }
  });
}

test('edge of the rollback bound: 288 back is rolled back, 289 back is a second index; both answer as the plain read', () => {
  const w = world(4242);
  const first = FIRST + 100000;                         // its own first block: its own index
  const grow = (c, to) => w.grow(c, to, first);
  const base = grow([], 600);
  const before = chainFactsLineages();
  chainFactsAt(base, first + 599);
  const one = chainFactsLineages();
  const at288 = grow(base.slice(0, 600 - 288), 600);
  const a = chainFactsAt(at288, first + 599);
  assert.equal(chainFactsLineages(), one, '288 blocks back is the same index');
  same(a, chainFactsAt(plain(at288), first + 599), w.keys, '288 back');
  const at289 = grow(at288.slice(0, 600 - 289), 600);
  const b = chainFactsAt(at289, first + 599);
  assert.equal(chainFactsLineages(), Math.min(3, one + 1), '289 blocks back is another index');
  same(b, chainFactsAt(plain(at289), first + 599), w.keys, '289 back');
  same(chainFactsAt(at288, first + 599), chainFactsAt(plain(at288), first + 599), w.keys, '288 view again');
  same(chainFactsAt(base, first + 599), chainFactsAt(plain(base), first + 599), w.keys, 'the first view again');
  assert.ok(before <= 3);
});

test('totals', () => { console.log(`compared ${compared} answers over ${queries} reads, ${rollbacks} reorgs within the bound, ${deeper} deeper`); });
