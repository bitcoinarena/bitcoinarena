// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4783 (audit wf20 d2-game-hosting-3): A MARKET'S CODE MUST NOT ABORT THE SEAT. decide() answering a few million small rows ran the
// market sandbox's worker thread out of its heap inside V8's JSON builtin, which aborts the whole process (SIGABRT, #3067). Now the code runs
// in a process of its own, and its answer is bounded before it leaves the context.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parse } from 'acorn';
import { checkMarketCode } from '../../arena-protocol/src/market-check.js';
import * as SB from '../src/market-sandbox.js';

const { runMarketCode } = SB; const MARKET_ANSWER_MAX = SB.MARKET_ANSWER_MAX ?? 65536;
const SANDBOX = fileURLToPath(new URL('../src/market-sandbox.js', import.meta.url));
const CODE = [
  'function decide(reads, market) {',
  '  const rows = Array.from({ length: 2500000 }, (unused, index) => ({ index, side: "up" }));',
  '  return { outcome: market.outcomes[0], rows };',
  '}',
].join('\n');

test('#4783: the attack code passes the node\'s own check', () => {
  const c = checkMarketCode(CODE, parse);
  assert.equal(c.ok, true, JSON.stringify(c.problems));
});

test('#4783: a market code that exhausts its heap in the answer fails its read alone; the seat process lives on', () => {
  const script = `const { runMarketCode } = await import(${JSON.stringify(SANDBOX)});
    const r = await runMarketCode({ code: ${JSON.stringify(CODE)}, reads: {}, market: { outcomes: ['YES', 'NO'] } }, { limitMs: 30000 });
    process.stdout.write('SEAT ALIVE ' + JSON.stringify({ ok: r.ok, why: r.why })); process.exit(0);`;
  const p = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 90000 });
  const fatal = /FATAL ERROR[^\n]*/.exec(String(p.stderr));
  assert.match(String(p.stdout), /SEAT ALIVE \{"ok":false/, `the seat process died (status ${p.status}, signal ${p.signal}): ${fatal ? fatal[0] : String(p.stderr).slice(0, 200)}`);
  assert.equal(p.status, 0);
});

test('#4783: an answer over the bound is refused; a small answer still comes back whole', async () => {
  const big = await runMarketCode({ code: `function decide() { return "x".repeat(${MARKET_ANSWER_MAX + 1}); }`, reads: {}, market: null }, { limitMs: 10000 });
  assert.equal(big.ok, false); assert.equal(big.why, 'The answer is too large');
  const ok = await runMarketCode({ code: 'function decide(reads, market) { return { outcome: market.outcomes[1], n: reads.a, s: "\\u00e9\\n" }; }', reads: { a: 7 }, market: { outcomes: ['Yes', 'No'] } }, { limitMs: 10000 });
  assert.deepEqual(ok, { ok: true, out: { outcome: 'No', n: 7, s: 'é\n' } });
  const none = await runMarketCode({ code: 'function decide() { return undefined; }', reads: {}, market: null }, { limitMs: 10000 });
  assert.deepEqual(none, { ok: false, why: 'decide returned nothing' });
});
