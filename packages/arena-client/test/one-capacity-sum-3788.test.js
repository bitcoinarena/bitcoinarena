// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE CAPACITY SUM FOR EVERY SURFACE (kanban #3788, feedback #574): the wallet's Federations box said "Possible capacity 450,000 sat" while the
// caps of the open federations (Health: 150k + 100k + 150k) made 400,000 - a federation that takes no deposit was counted as capacity. The
// sum counts the OPEN federations only; the funds held still count every federation. index.html's paintCustody is run against stubs: the
// capacity row, its tooltip and the box's tooltip say the same sum.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pageFunction } from './page-script.js';
import * as F from '../src/federations.js';

const open = (f, cap, res) => ({ federation: f, status: 'OPEN', exposureCapSats: String(cap), reserveSats: String(res), load: res / cap });
const FEDS = [open('aa', 150000, 3000), open('bb', 100000, 0), open('cc', 150000, 1000),
  { federation: 'dd', status: 'CRITICAL', exposureCapSats: '50000', reserveSats: '150', load: 0.003 }];

test('feedback #574: three open federations (150k + 100k + 150k) and one CRITICAL at 50k - the possible capacity is 400,000 sat', () => {
  const s = F.custodySummary(FEDS);
  assert.equal(s.capSats, '400000');
  assert.equal(s.reserveSats, '4150', 'the funds held still count every federation');
  assert.equal(s.freeSats, '396000');
  assert.deepEqual([s.federations, s.open], [4, 3]);
  const said = F.custodySays(s);
  assert.match(said.line, /capacity 400,000 sat/);
  assert.match(said.tip, /Possible capacity, what the guardians' bonds of the 3 open federations cover: 400,000 sat\. A federation that takes no deposit \(draining, critical, halted or closed\) is not counted\./);
  assert.doesNotMatch(said.tip, /450,000/);
  // the health band is the open federations' load
  assert.equal(F.custodySummary([open('aa', 100000, 50000), { federation: 'zz', status: 'HALTED', exposureCapSats: '900000', reserveSats: '0' }]).load, 0.5);
});

test('the page\'s Federations box: the capacity row, its tooltip and the box\'s tooltip say one sum', () => {
  const HTML = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  const at = HTML.indexOf('    const paintCustody = () => {');
  assert.ok(at > 0);
  const SRC = HTML.slice(at, HTML.indexOf('\n    };\n', at) + 7);
  const el = { style: {}, dataset: {}, title: '' };
  let drawn = null;
  const window = { ARENA_FED_LOADS: new Map(FEDS.map((f) => [f.federation, f])), ArenaWallet: { drawCustody: (_, p) => { drawn = p; } } };
  const ARENACLIENT = { custodySummary: F.custodySummary, custodySays: F.custodySays };
  pageFunction(new URL('../../../src/arena-ui/index.html', import.meta.url), ['document', 'window', 'ARENACLIENT'], SRC, 'return paintCustody;')(
    { getElementById: () => el }, window, ARENACLIENT)();
  const cap = drawn.rows.find((r) => r.k === 'Possible capacity');
  assert.equal(cap.v, '400,000 sat');
  assert.match(cap.tip, /cover: 400,000 sat\./);
  assert.match(el.title, /cover: 400,000 sat\./);
  assert.doesNotMatch(JSON.stringify(drawn) + el.title, /450,000/);
});
