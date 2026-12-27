// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6017: tools/chain-base.mjs writes the chain the page ships and refuses a pinned file that does not stand; the hosted Next Block client
// carries each pinned file as its own asset; the pins of THIS tree have their files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { blockHashOf } from '../../arena-protocol/src/chain.js';
import { hash256 } from '../../arena-protocol/src/tx.js';
import { blockOf } from '../../arena-protocol/tools/bond.js';
import { CHAIN_BASES } from '../src/chain-base-compiled.js';
import { unpackChain } from '../src/headers.js';
import { baseOf, writeBase, baseRefusals, BASE_DEEP, BASE_DAYS } from '../../../tools/chain-base.mjs';

const ROOT = new URL('../../../', import.meta.url).pathname, PINS = 'packages/arena-client/src/chain-base-compiled.js';
function run(n) { const out = []; let prev = new Uint8Array(32); for (let i = 0; i < n; i++) { const { header } = blockOf(hash256, [new Uint8Array(32).fill((i + 1) & 0xff)], { previous: prev }); out.push(header); prev = blockHashOf(header); } return out; }
function tree() { const r = mkdtempSync(join(tmpdir(), 'chain-base-')); mkdirSync(join(r, 'src/arena-ui'), { recursive: true }); mkdirSync(join(r, 'packages/arena-client/src'), { recursive: true }); writeFileSync(join(r, PINS), readFileSync(join(ROOT, PINS))); return r; }
const pinsOf = (text) => JSON.parse(text.slice(text.indexOf('freeze(') + 7, text.lastIndexOf(')')));

test('#6017 the pins of this tree have their files, whole and holding the network\'s anchor', () => { assert.deepEqual(baseRefusals(ROOT, CHAIN_BASES), []); });

test('#6017 the base is cut BASE_DEEP below the tip, written under its hash and pinned; a second one takes the first\'s place', () => {
  const chain = run(300), r = tree(), base = baseOf(chain);
  assert.equal(base.headers, 300 - BASE_DEEP);
  const one = pinsOf(writeBase(r, 'aa', base, {}));
  assert.deepEqual(one, { aa: { sha256: base.sha256, headers: 156 } });
  const back = unpackChain(new Uint8Array(readFileSync(join(r, `src/arena-ui/chain-${base.sha256}.bin`))));
  assert.deepEqual(Buffer.from(back.at(-1)), Buffer.from(chain[155]));
  const next = baseOf(run(310));
  assert.deepEqual(pinsOf(writeBase(r, 'aa', next, one)), { aa: { sha256: next.sha256, headers: 166 } });
  assert.throws(() => baseOf(run(BASE_DEEP)), /not more than/);
});

test('#6017 the check names a missing file, a changed one, a chain without the anchor, and one that is too old', () => {
  const r = tree(), base = baseOf(run(200)), bases = pinsOf(writeBase(r, 'mainnet', base, {})), at = join(r, `src/arena-ui/chain-${base.sha256}.bin`);
  assert.match(baseRefusals(r, bases).join(), /does not hold the network's anchor/);
  assert.match(baseRefusals(r, bases, (base.tipTime + (BASE_DAYS + 1) * 86400) * 1000).join(), /15\.0 days old/);
  assert.doesNotMatch(baseRefusals(r, bases, (base.tipTime + 86400) * 1000).join(), /days old/);
  const b = readFileSync(at); b[40] ^= 1; writeFileSync(at, b);
  assert.match(baseRefusals(r, bases).join(), /not the pinned one/);
  assert.match(baseRefusals(tree(), bases).join(), /is not there/);
});
