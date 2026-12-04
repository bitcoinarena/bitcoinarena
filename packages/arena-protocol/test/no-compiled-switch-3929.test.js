// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// NO RELEASE SWITCHES A NETWORK RULE ON BY ITSELF (kanban #3929, spec §27A.10 point 4, RULED 2026-11-28): from 2.0 on every new rule sits behind
// a protocol version (activated by census support, #3921) or a ballot (#329) - never a height, a date or a flag compiled into a release. The
// heights already named in the code stay as history; no new one is added and none changes (a null that becomes a number is a new switch).
// This test holds that history: an exported *_HEIGHT / *_FROM_MS / *_SINCE_MS constant that is new or changed fails it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIRS = ['arena-protocol/src', 'arena-node/src', 'arena-client/src', 'arena-installer/src', 'nextblock/src'];

/** Every exported switch-like constant: "<dir>/<file>:<NAME>" -> its value text (comments out, spaces collapsed). */
export function compiledSwitches(root = ROOT) {
  const out = {};
  for (const d of DIRS) {
    let files; try { files = readdirSync(join(root, d)).filter((f) => f.endsWith('.js')); } catch { continue; }
    for (const f of files) {
      const t = readFileSync(join(root, d, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
      for (const m of t.matchAll(/export const ([A-Z0-9_]*(?:_HEIGHT|_FROM_MS|_SINCE_MS))\s*=\s*([^;]*);/g)) out[`${d}/${f}:${m[1]}`] = m[2].replace(/\s+/g, ' ').trim();
    }
  }
  return out;
}

// THE HISTORY at the 2.0 line when the rule was made (worktree-health-199, 2026-11-28). Nothing is added here: a new rule is a protocol
// version or a ballot. The one exception, ruled: price-front-cutover.js PRICE_FRONT_CHECK_HEIGHT, release 2026.1.9.31's cut-over for the
// rounds of 27..39, carried on 2.0 byte for byte as on 1.9 (spec ruling #4066 comment 12493: "the last compiled height of its kind").
const HISTORY = Object.freeze(JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'compiled-switches-3929.json'), 'utf8')));

test('#3929 no new or changed compiled activation height or date: new rules are protocol versions or ballots', () => {
  const now = compiledSwitches();
  const added = Object.keys(now).filter((k) => !(k in HISTORY));
  const changed = Object.keys(now).filter((k) => k in HISTORY && HISTORY[k] !== now[k]);
  assert.deepEqual(added, [], `new compiled switches (spec §27A.10 point 4 forbids them): ${added.map((k) => `${k} = ${now[k]}`).join('; ')}`);
  assert.deepEqual(changed, [], `changed compiled switches: ${changed.map((k) => `${k}: ${HISTORY[k]} -> ${now[k]}`).join('; ')}`);
});

test('#3929 the guard sees a new height (a planted constant is caught)', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'switch-3929-'));
  mkdirSync(join(dir, 'arena-protocol/src'), { recursive: true });
  writeFileSync(join(dir, 'arena-protocol/src/x.js'), 'export const NEW_RULE_HEIGHT = Object.freeze({ testnet4: 170000 }); // a switch\n');
  assert.deepEqual(compiledSwitches(dir), { 'arena-protocol/src/x.js:NEW_RULE_HEIGHT': 'Object.freeze({ testnet4: 170000 })' });
});
