// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4871 (prepub K-15): MARKET CODE RAN UNCONFINED, AND THE CHECK'S NAME FILTER IS BYPASSED BY A COMPUTED KEY. market-check.js refuses
// `constructor` by name, but `x[k]` with k joined at run time passes it and reached the Function constructor in the sandbox's context; the
// market child was a plain node process of the seat's user (network and files open); the compile child too; and the core process stepped
// down from bwrap to node's permission model and on to 'plain' (unconfined) by itself. Now: the context has no function constructor whatever
// the key; the market and compile children start as the core process does (bwrap, else the permission model); 'auto' never reaches 'plain'.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'acorn';
import { checkMarketCode } from '../../arena-protocol/src/market-check.js';
import * as sandbox from '../src/market-sandbox.js';
import * as supervisor from '../src/core-supervisor.js';
import * as apart from '../src/core-compile-apart.js';
import { coreBudget } from '../src/core-depth.js';

const BYPASS = `function decide(reads, market) {
  const parts = ['constr', 'uctor'];
  const k = parts.join('');
  const f = (() => 0)[k];
  const g = (function () { return 0; })[k];
  return { a: f.name, b: g.name, c: typeof f([]) };
}`;

const confined = (args) => args.some((a) => /^--(experimental-)?permission$/.test(a));

test('#4871: the computed-key code passes the node\'s own check (the bypass is real)', () => {
  const c = checkMarketCode(BYPASS, parse);
  assert.equal(c.ok, true, JSON.stringify(c.problems));
});

test('#4871: a computed constructor key reaches no Function constructor in the market context', async () => {
  const r = await sandbox.runMarketCode({ code: BYPASS, reads: {}, market: null }, { limitMs: 20000 });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.notEqual(r.out.a, 'Function', `an arrow function's computed constructor key gave ${r.out.a}`);
  assert.notEqual(r.out.b, 'Function', `a function's computed constructor key gave ${r.out.b}`);
  const ok = await sandbox.runMarketCode({ code: 'function decide(reads, market) { return { outcome: market.outcomes[1], n: [1, 2].map((x) => x * reads.a), s: (12).toLocaleString() }; }', reads: { a: 3 }, market: { outcomes: ['Yes', 'No'] } }, { limitMs: 20000 });
  assert.deepEqual(ok, { ok: true, out: { outcome: 'No', n: [3, 6], s: '12' } });
});

test('#4871: the market child starts confined (bwrap or the permission model), never as a plain process in auto', () => {
  assert.equal(typeof sandbox.marketCommand, 'function', 'the market child has no confined command');
  const [cmd, args, mode] = sandbox.marketCommand('auto');
  assert.ok(mode === 'bwrap' || mode === 'node', mode);
  assert.ok(confined(args), `the market child runs without node's permission model: ${cmd} ${args.join(' ')}`);
  if (mode === 'bwrap') assert.ok(args.includes('--unshare-all'), 'bwrap without --unshare-all');
  const iso = sandbox.marketIsolation();
  assert.ok(iso && (iso.mode === 'bwrap' || iso.mode === 'node'), JSON.stringify(iso));
});

test('#4871: the compile child starts confined too', () => {
  assert.equal(typeof apart.compileCommand, 'function', 'the compile child has no confined command');
  const [, args, mode] = apart.compileCommand(96, 'auto');
  assert.ok(mode === 'bwrap' || mode === 'node', mode);
  assert.ok(confined(args), 'the compile child runs without node\'s permission model');
  assert.ok(args.includes('--max-old-space-size=96'));
  const r = apart.prepareApart(new Map([['core.mjs', 'export const DECIDE = { name: "k15", decide() { return "DRAW"; } };']]), { heap: { maxOldGenerationSizeMb: 128 }, ms: 20000, budget: coreBudget() });
  assert.equal(r.ok, true, r.why);
});

test('#4871: isolation fails closed - auto steps from bwrap to the permission model, never to plain', () => {
  assert.equal(typeof supervisor.stepDown, 'function', 'no step-down rule');
  assert.equal(supervisor.stepDown('auto', 'bwrap'), 'node');
  assert.equal(supervisor.stepDown('auto', 'node'), null);
  assert.equal(supervisor.stepDown('bwrap', 'bwrap'), null);
  assert.equal(supervisor.isolationOf('node').network, 'open');
  assert.equal(supervisor.isolationOf('bwrap').network, 'none');
});
