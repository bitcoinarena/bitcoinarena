// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A THEFT ESCROW HELD FOR AN UNREAD CAP, ON THE OWNER'S OVERVIEW (kanban #4492, RULED comment 13863 point 4): a node of the arbitration set names
// each escrow its arbiter holds - the federation (8 hex), the amount and the terminal reason by name - as a "To do" line beside "Your node can't be
// reached"; nothing when none is held. The node reads its arbiter's GET /status (theftHeld) at GET /owner/theft-held; the page's watch, run as written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const PAGE = readFileSync(new URL('../pages/owner.html', import.meta.url), 'utf8');
const WATCH = /(async function theftHeldWatch\(\) \{[\s\S]*?\n\})\n/.exec(PAGE);

async function overview(answer) {
  const needs = new Map();
  const need = (key, level, text, section) => { if (level) needs.set(key, { level, text, section }); else needs.delete(key); };
  const asked = [];
  const ctx = vm.createContext({ need, Number, String, Math, getJson: async (p) => { asked.push(p); return answer; } });
  vm.runInContext(WATCH[1] + '\nthis.run = theftHeldWatch;', ctx);
  await ctx.run();
  return { list: [...needs.values()], asked };
}

test('#4492 one held theft escrow is a To do line on the Overview: its federation, amount and reason; none held, no line', async () => {
  assert.ok(WATCH, 'owner.html watches the held theft escrows');
  const fid = 'ab12cd34'.padEnd(64, '0');
  const one = await overview({ held: [{ federation: fid, escrowMsat: '50000000', why: 'cap session 39 not available' }] });
  assert.deepEqual(one.asked, ['/owner/theft-held']);
  assert.equal(one.list.length, 1);
  assert.equal(one.list[0].level, 'bad');
  assert.equal(one.list[0].section, 'overview');
  assert.match(one.list[0].text, /ab12cd34/);
  assert.match(one.list[0].text, /50,000 sat/);
  assert.match(one.list[0].text, /cap session 39 not available/);
  assert.deepEqual((await overview({ held: [] })).list, []);
});

test('#4492 the node answers GET /owner/theft-held from its arbiter\'s status', () => {
  const src = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  assert.match(src, /url\.pathname === '\/owner\/theft-held'/);
});
