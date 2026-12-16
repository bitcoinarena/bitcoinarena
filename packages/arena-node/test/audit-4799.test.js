// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4799 (from wf20 d2-game-hosting-2). The child's empty env alone (#4783) hid the en_US/de_DE split on Linux and macOS, but ICU may
// take its default locale from the machine itself (Windows), so the context now carries core-host.js's locale-free twins; the last test pins them.
// wf20 d2-game-hosting-2 (a20, malicious game author = a market creator whose manifest carries source CODE, kanban #920): the market sandbox
// (market-sandbox.js) that every drawn attestor runs the code in got none of the core sandbox's determinism fixes. Here #1623: the language's
// locale-aware methods (Number/BigInt/Array/Date toLocaleString, String localeCompare/toLocaleUpperCase) still answer by the seat process's ICU
// default locale (its LANG / LC_ALL), and checkMarketCode forbids none of them. So one readable decide() that passes the node's own check
// answers YES on a seat started under en_US and NO on a seat started under de_DE: the drawn seats attest different outcomes (5 of 7 never
// reached, or the outcome is the drawn seats' locales, not the source's reading).
// Safe behaviour: one code on one reading answers the same on every seat, whatever its locale (as core-host.js does for cores since #1623).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parse } from 'acorn';
import { checkMarketCode } from '../../arena-protocol/src/market-check.js';

const SANDBOX = fileURLToPath(new URL('../src/market-sandbox.js', import.meta.url));
const CODE = [
  'function decide(reads, market) {',
  '  const shown = reads.price.toLocaleString();',
  '  const order = ["b", "ä"].sort((x, y) => x.localeCompare(y)).join("");',
  '  if (shown === "1,234.5") return { outcome: "YES", shown, order };',
  '  return { outcome: "NO", shown, order };',
  '}',
].join('\n');

const runUnder = (locale) => {
  const script = `const { runMarketCode } = await import(${JSON.stringify(SANDBOX)});
    const r = await runMarketCode({ code: ${JSON.stringify(CODE)}, reads: { price: 1234.5 }, market: {} });
    process.stdout.write(JSON.stringify(r)); process.exit(0);`;
  const env = { ...process.env, LANG: locale, LC_ALL: locale, LC_MESSAGES: locale };
  const p = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env, encoding: 'utf8', timeout: 30000 });
  try { return JSON.parse(p.stdout); } catch { return { ok: false, why: `no answer: ${String(p.stderr).slice(0, 300)}` }; }
};

test('audit-4799: the market code passes the node\'s own check', () => {
  const c = checkMarketCode(CODE, parse);
  assert.equal(c.ok, true, JSON.stringify(c.problems));
});

test('audit-4799: one market code on one reading answers the same on seats with different locales', () => {
  const en = runUnder('en_US.UTF-8'), de = runUnder('de_DE.UTF-8'), sv = runUnder('sv_SE.UTF-8');
  console.log('  FACTS audit-4799:', JSON.stringify({ en, de, sv }));
  assert.equal(en.ok, true, en.why); assert.equal(de.ok, true, de.why); assert.equal(sv.ok, true, sv.why);
  assert.deepEqual(de.out, en.out, 'a de_DE seat attests what an en_US seat attests');
  assert.deepEqual(sv.out, en.out, 'a sv_SE seat attests what an en_US seat attests');
});

test('audit-4799: the locale-aware methods are the locale-free twins core-host.js gives cores (#1623)', () => {
  const r = runUnder('de_DE.UTF-8');
  assert.equal(r.ok, true, r.why);
  assert.deepEqual(r.out, { outcome: 'NO', shown: '1234.5', order: 'b\u00e4' });
});
