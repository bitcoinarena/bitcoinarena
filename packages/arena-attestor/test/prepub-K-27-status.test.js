// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// PREPUB K-21..K-27 (kanban #4877), the attestor item: arena-attestor.mjs serves GET /status on 0.0.0.0 (its peers pull words from it), and
// /status listed every node it reads - its start list included, which on a host beside the seats is http://127.0.0.1:<port> and LAN
// addresses: a map of the operator's internal network for anyone who asks. Now a stranger is told the public nodes and how many others
// there are; a caller on this machine still sees the whole list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { statusNodes } from '../src/seat-discovery.js';

const LIST = ['http://127.0.0.1:31221', 'http://192.168.1.18:6231', 'https://seat1.testnet.bitcoinarena.io', 'http://localhost:9', 'https://n2.example/x'];

test('K-27 a stranger asking /status sees only public node addresses and a count of the rest', () => {
  assert.deepEqual(statusNodes(LIST, '203.0.113.9'), { nodes: ['https://seat1.testnet.bitcoinarena.io', 'https://n2.example/x'], otherNodes: 3 });
  assert.deepEqual(statusNodes(LIST, '::ffff:203.0.113.9'), { nodes: ['https://seat1.testnet.bitcoinarena.io', 'https://n2.example/x'], otherNodes: 3 });
});

test('K-27 a caller on this machine sees the whole list (the operator\'s own checks)', () => {
  for (const a of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) assert.deepEqual(statusNodes(LIST, a), { nodes: LIST, otherNodes: 0 });
});

test('K-27 /status answers through statusNodes for its nodes and its start list', () => {
  const bin = readFileSync(new URL('../bin/arena-attestor.mjs', import.meta.url), 'utf8');
  const at = bin.indexOf("url.pathname === '/status'");
  const body = bin.slice(at, bin.indexOf('res.writeHead(404)', at));
  assert.ok(/statusNodes\(nodesNow\(\)/.test(body), 'the nodes go through statusNodes');
  assert.ok(/statusNodes\(START/.test(body), 'the start list too');
  assert.ok(!/start: START[,\s]/.test(body) && !/nodes: nodesNow\(\)/.test(body), 'no raw list left');
});
