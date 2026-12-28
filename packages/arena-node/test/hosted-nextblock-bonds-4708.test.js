// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4708 (live 2026-12-12 ~12:0xZ/14:5xZ, Next Block v11 hosted at seat4/seat7): "Not played: the seats refused the session: no proven
// endpoint: bond providers 1 and 2 are the same source, https://seat7.testnet.bitcoinarena.io/bond: one server listed twice is not two". The
// round's census held 2-4 bonds per seat (a re-bond keeps the earlier one), and the hosted shell made one bond provider per census ENTRY at its
// member's address - two bonds of one seat were one source twice. One provider per seat (node key), and per address: a seat whose address is
// another member's (two seats behind one host) is not a second source either.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

const ROOT = new URL('../../../', import.meta.url).pathname;
function shell() {
  const W = {};
  runInNewContext(readFileSync(join(ROOT, 'tools/hosted-nextblock/shell.js'), 'utf8'), { window: W, URL, btoa, globalThis: W });
  const plain = (x) => JSON.parse(JSON.stringify(x));   // out of the sandbox's realm, for deepEqual
  return { bondEntriesOf: W.NB_HOSTED.bondEntriesOf && ((...a) => plain(W.NB_HOSTED.bondEntriesOf(...a))) };
}
const k = (n) => String(n).repeat(64).slice(0, 64);
const committee = [
  { node: k('a'), endpoint: 'wss://seat4.example.org' }, { node: k('b'), endpoint: 'wss://seat7.example.org' },
  { node: k('c'), endpoint: 'https://seat1.example.org' }, { node: k('d'), endpoint: 'https://seat3.example.org' },
];
const entry = (key, n) => ({ key, transaction: key.slice(0, 4) + n, branch: [], position: n });

test('#4708 a seat holding three bonds in the census is one bond provider, not three', () => {
  const N = shell();
  assert.equal(typeof N.bondEntriesOf, 'function', 'the shell names the census entries it makes providers of');
  // census order as seat4 served it: seat7 (b) holds three bonds, seat4 (a) two
  const entries = [entry(k('b'), 1), entry(k('b'), 2), entry(k('a'), 1), entry(k('b'), 3), entry(k('a'), 2), entry(k('c'), 1), entry(k('d'), 1)];
  const got = N.bondEntriesOf(entries, committee, (e) => e.key);
  assert.equal(got.length, 3);
  assert.deepEqual(got.map((x) => x.rank), [0, 1, 2], 'rank order, the first three seats');
  assert.deepEqual(got.map((x) => x.at), ['https://seat4.example.org', 'https://seat7.example.org', 'https://seat1.example.org'], 'three different sources');
  assert.deepEqual(got.map((x) => x.entry.transaction), [k('a').slice(0, 4) + 1, k('b').slice(0, 4) + 1, k('c').slice(0, 4) + 1], 'each seat\'s first bond in the census');
});

test('#4708 two seats at one address are one source: the next seat at another address is taken instead', () => {
  const N = shell();
  const shared = [{ node: k('a'), endpoint: 'wss://host.example/guardian-1' }, { node: k('b'), endpoint: 'wss://host.example/guardian-2' }, ...committee.slice(2)];
  const entries = [entry(k('a'), 1), entry(k('b'), 1), entry(k('c'), 1), entry(k('d'), 1)];
  const got = N.bondEntriesOf(entries, shared, (e) => e.key);
  assert.deepEqual(got.map((x) => x.at), ['https://host.example/guardian-1', 'https://seat1.example.org', 'https://seat3.example.org']);
  // an entry of no committee seat, or one with no branch, is no provider
  assert.deepEqual(N.bondEntriesOf([{ key: k('e'), branch: [] }, { key: k('a') }], committee, (e) => e.key), []);
});
