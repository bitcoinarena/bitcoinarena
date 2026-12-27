// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6996: witnessRunsOf hands out the same signed advertisements, in the same order, as the plain reading of every run; signedAdvertEnds names every end.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseTransaction, witnessRunsOf, committedIds, blockMerkleRoot, RUN_BYTES_TIMES, PLAIN_BYTES_MOST } from '../src/tx.js';
import { merkleBranchOf, merkleBranchesOf, merkleRootFromProof } from '../src/chain.js';
import { signedAdvertEnds, decodeAdvert } from '../src/advert.js';
import { splitBlock } from '../src/block.js';
import { decodeAncestorAdvert } from '../src/ancestor.js';
import { fromHex } from '../src/hash.js';
import { plainRuns, plainBytes, readings } from '../tools/plain-witness-reading.mjs';
import { ownForms, ancestorForms, pieces, rawWith } from './advert-forms-fixture.js';

const b = (n, x) => new Uint8Array(n).fill(x), LEAF = [b(38, 1), b(33, 2)], SIG = b(64, 9), OWN = ownForms(), OLD = ancestorForms(), ALL = [...OWN, ...OLD];
const same = (raw, what) => { const got = readings(witnessRunsOf(parseTransaction(raw))), want = readings(plainRuns(parseTransaction(raw))); assert.deepEqual(got, want, what); return got; };
let seed = 7; const rnd = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };

test('every form is a form: 576 of today\'s layout, 6 of the ancestor\'s; its own end is among the ends, alone and with other bytes around it', () => {
  assert.deepEqual([OWN.length, OLD.length], [576, 6]);
  for (const { name, bytes } of ALL) {
    const body = bytes.subarray(0, bytes.length - 64); if (name.startsWith('ancestor')) decodeAncestorAdvert(body); else decodeAdvert(body);
    assert.ok(signedAdvertEnds(bytes).includes(bytes.length), name); const more = Uint8Array.from([...b(7, 3), ...bytes, ...b(300, 0x5a)]); assert.ok(signedAdvertEnds(more, 7).includes(7 + bytes.length), name);
  }
});
test('no end is missing: whatever length a decoder reads is named, for every form and what follows it', () => {
  for (const { name, bytes } of ALL.filter((_, i) => i % 5 === 0 || i >= OWN.length)) for (const after of [b(260, 0), b(260, 0x5f), Uint8Array.from({ length: 260 }, () => [0x5a, 0x5b, 0x5c, 0x5d, 0x5e, 0x5f, 0][rnd(7)])]) {
    const s = Uint8Array.from([...bytes, ...after]), ends = signedAdvertEnds(s), read = [];
    for (let n = 65; n <= s.length; n++) { const body = s.subarray(0, n - 64); let ok = false; try { decodeAdvert(body); ok = true; } catch { /* not this layout */ } if (!ok) try { decodeAncestorAdvert(body); ok = true; } catch { /* nor that */ } if (ok) read.push(n); }
    for (const n of read) assert.ok(ends.includes(n), `${name}: ${n}`); assert.ok(ends.length <= 71);
  }
});
test('one body, however its pieces are cut and whatever stands beside it: the plain reading\'s answer', () => {
  for (const { name, bytes } of ALL) for (const size of [80, 33 + rnd(40)]) assert.equal(same(rawWith([[SIG, ...pieces(bytes, size), ...LEAF]]), name)[name.startsWith('ancestor') ? 'ancestor' : 'own'].length >= 1, true, name);
  for (const { name, bytes } of ALL.filter((_, i) => i % 29 === 0)) {
    same(rawWith([[SIG, bytes, ...LEAF]]), `${name} whole`); same(rawWith([[b(1, 3), ...pieces(bytes, 7), ...LEAF], [bytes]]), `${name} in sevens, and whole in a second input`);
    const gaps = pieces(bytes, 60).flatMap((p) => [new Uint8Array(0), p, new Uint8Array(0)]); assert.ok(gaps.length < 60); same(rawWith([[new Uint8Array(0), ...gaps, ...LEAF]]), `${name} with items of no bytes`);
  }
});
test('several bodies in one transaction, one behind the other and one inside the other, come in the same order', () => {
  for (let i = 0; i < 60; i++) { const pick = () => ALL[rnd(ALL.length)].bytes; same(rawWith([[...pieces(pick(), 80), ...pieces(pick(), 71), ...LEAF], [pick(), ...pieces(pick(), 80)]]), `pair ${i}`); }
  // a body whose operator id is itself a signed body
  const inner = OWN[0].bytes, outer = Uint8Array.from([...inner.subarray(0, 35), inner.length >> 8, inner.length & 255, ...inner, ...inner.subarray(39)]);
  same(rawWith([[...pieces(outer, 5), ...LEAF]]), 'one inside the other');
});
test('bytes changed at random: the plain reading\'s answer', () => {
  for (let i = 0; i < 1500; i++) { const x = Uint8Array.from(ALL[rnd(ALL.length)].bytes); for (let k = 0; k <= rnd(3); k++) x[rnd(x.length)] = [0, 1, 2, 3, 255, 0x5a + rnd(6), rnd(256)][rnd(7)]; same(rawWith([[SIG, ...pieces(x, 80), ...LEAF]]), `change ${i}`); }
});
test('the block with bonds, the parse already read and a stack given by hand', () => {
  for (const raw of splitBlock(fromHex(readFileSync(new URL('./fixtures/regtest-block.hex', import.meta.url), 'utf8').trim())).transactions) {
    const got = same(raw, 'the block'), read = parseTransaction(raw); void read.witnesses; assert.deepEqual(readings(witnessRunsOf(read)), got); assert.deepEqual(readings(witnessRunsOf({ witnesses: read.witnesses })), got);
    const other = parseTransaction(raw); other.witnesses = [[OWN[3].bytes]]; assert.equal(readings(witnessRunsOf(other)).own.length, 1, 'a witness set later is the one read');
  }
});
test('sizes: transactions of many items in a process of 128 MB', () => {
  const here = new URL('./advert-forms-fixture.js', import.meta.url).href, tx = new URL('../src/tx.js', import.meta.url).href, advert = new URL('../src/advert.js', import.meta.url).href;
  const code = `const F = await import(${JSON.stringify(here)}), T = await import(${JSON.stringify(tx)}), A = await import(${JSON.stringify(advert)});
const b = (n, x) => new Uint8Array(n).fill(x), real = F.ownForms()[63].bytes, empty = new Uint8Array(0), cases = {};
for (const n of [200, 400, 800, 1000]) cases[n + ' items of 80'] = [Array.from({ length: n }, () => b(80, 3)).concat(F.pieces(real, 80))];
cases['many of no bytes'] = [Array(600000).fill(empty).concat(F.pieces(real, 80), Array(600000).fill(empty))];
const one = [b(1, 3), b(1, 0), b(1, 1)]; cases['many of one byte'] = [F.pieces(real, 80).concat(Array.from({ length: 300000 }, (_, i) => one[i % 3]))];
cases['many inputs'] = Array.from({ length: 20000 }, () => [empty, b(1, 3), empty]).concat([F.pieces(real, 80)]);
cases['a real one, a thousand times'] = Array.from({ length: 1000 }, () => F.pieces(real, 80));
const same = (x) => x.length === real.length && x.every((v, i) => v === real[i]);
for (const [name, stacks] of Object.entries(cases)) { const t = Date.now(), tx = T.parseTransaction(F.rawWith(stacks)); let runs = 0, bytes = 0, found = 0; for (const r of T.witnessRunsOf(tx)) { runs++; bytes += r.length; if (same(r)) found++; }
  console.log(JSON.stringify({ name, runs, bytes, found, ms: Date.now() - t, rss: Math.round(process.memoryUsage().rss / 1e6) })); }`;
  const r = spawnSync(process.execPath, ['--max-old-space-size=128', '--input-type=module', '-e', code], { encoding: 'utf8', timeout: 100000 });
  console.log(r.stdout); assert.equal(r.status, 0, r.stderr.slice(-800)); const rows = r.stdout.trim().split('\n').map((x) => JSON.parse(x)); assert.equal(rows.length, 8);
  for (const x of rows) { assert.ok(x.found >= 1, `${x.name}: the advertisement is found`); assert.ok(x.rss < 700, `${x.name}: ${x.rss} MB`); assert.ok(x.ms < 20000, `${x.name}: ${x.ms} ms`); } assert.equal(rows[7].found, 1000);
});
/** `n` starts, each a head whose guardian list is counted from there to one common end; `gap` bytes a start. */
function nested(n, gap, last) {
  const end = OWN.find((x) => x.name === 'one bare 0').bytes, cut = end.length - 64 - 8 - 2 - 2 - 1, head = end.subarray(0, cut - 2), tail = end.subarray(cut), body = [], total = n * gap + last;
  for (let i = 0; i < n; i++) { const x = new Uint8Array(gap), rest = total - i * gap - head.length - 2, count = Math.floor(rest / 65); x.set(head, 0); x.set([(count >> 8) & 255, count & 255], head.length); body.push(x); }
  const pad = (total - head.length - 2) % 65;   // the same for every start: gap is a multiple of 65
  return [...body, ...pieces(new Uint8Array(last - pad), 60000), tail];
}
test('read to its end up to PLAIN_BYTES_MOST, bounded above it; the advertisement behind others is found in the first', () => {
  const real = OWN[7].bytes, look = (stack) => { const tx = parseTransaction(rawWith([stack])); let runs = 0, bytes = 0, found = 0; for (const r of witnessRunsOf(tx)) { runs++; bytes += r.length; if (r.length === real.length && r.every((v, i) => v === real[i])) found++; } return { runs, bytes, found }; };
  const small = [...nested(120, 260, 40000), ...pieces(real, 80)]; assert.ok(plainBytes({ witnesses: [small] }) < PLAIN_BYTES_MOST); const a = look(small); assert.ok(a.runs >= 120, `${a.runs} runs`); assert.equal(a.found, 1);
  const large = [...nested(1500, 195, 60000), ...pieces(real, 80)], size = large.reduce((n, x) => n + x.length, 0); assert.ok(plainBytes({ witnesses: [large] }) > PLAIN_BYTES_MOST); const b2 = look(large); assert.ok(b2.bytes <= RUN_BYTES_TIMES * size + 65536, `${b2.bytes}`);
});
test('the ids committed to, and the branches of a block, as before', () => {
  const ids = [b(32, 1), b(32, 2)], is = committedIds([...ids, b(31, 3), b(72, 1), new Uint8Array(0)]); assert.deepEqual([is(ids[0]), is(ids[1]), is(b(32, 3))], [true, true, false]);
  for (const n of [1, 2, 3, 7, 16, 33]) { const txids = Array.from({ length: n }, (_, i) => b(32, i + 1)), at = merkleBranchesOf(txids), root = blockMerkleRoot(txids); for (let i = 0; i < n; i++) { assert.deepEqual(merkleRootFromProof(txids[i], at(i), i), root); assert.deepEqual(merkleBranchOf(txids, i), at(i)); } assert.throws(() => at(n)); assert.throws(() => at(-1)); }
});
