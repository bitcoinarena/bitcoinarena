// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE FAILED CENSUS CHECK NO LONGER THROWS THE PLAYER BACK TO THE LIST (kanban #4901, the daily playtest #5112 2026-12-14 19:02Z): the testnet
// login page checks the census against the chain as soon as two nodes answered; that time one of them had no census for the round asked
// ("only 1 provider handed over the census ... seat6: 404"), the page left its automatic mode and re-listed the nodes (listNodes) - while the
// player had already tapped "Use this server". The re-listed screen hid the sign-in under the tap: "New here? Create a wallet" never became
// visible. Now a failed check is tried again (CHAIN_TRIES, CHAIN_RETRY_MS apart, with the nodes known by then), and once a node is tapped or
// picked the list never comes back over it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CHAIN_TRIES, CHAIN_RETRY_MS } from '../src/verify-page.js';

const VP = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8');
const chain = () => VP.slice(VP.indexOf('    const checkChain = () => {'), VP.indexOf('      return chainP;\n    };', VP.indexOf('    const checkChain = () => {')));

test('#4901 a failed census check is tried again before the page leaves its automatic mode', () => {
  assert.equal(CHAIN_TRIES, 3);
  assert.equal(CHAIN_RETRY_MS, 2000);
  const c = chain();
  assert.ok(c.length > 100, 'checkChain found');
  const fail = c.slice(c.indexOf('if (!ch.ok || ch.network !== TESTNET_DEV.network)'));
  assert.match(fail, /if \(!ch\.ok && \+\+chainTries < CHAIN_TRIES\) return new Promise\(\(r\) => setTimeout\(r, CHAIN_RETRY_MS\)\)\.then\(\(\) => \{ chainP = null; return checkChain\(\); \}\);/);
  assert.ok(fail.indexOf('++chainTries < CHAIN_TRIES') < fail.indexOf('listNodes()'), 'the retry comes before the list');
});

test('#4901 a node tapped or picked is never covered by the list again', () => {
  const fail = chain().slice(chain().indexOf('if (!ch.ok || ch.network !== TESTNET_DEV.network)'));
  assert.match(fail, /if \(picked \|\| tapped\) return;/);
  assert.ok(fail.indexOf('if (picked || tapped) return;') < fail.indexOf('listNodes()'));
  // the tap is known before it waits for the census
  const choose = VP.slice(VP.indexOf('      const choose = async () => {'), VP.indexOf("      li.addEventListener('click', choose);"));
  assert.ok(choose.indexOf('tapped = true;') > 0 && choose.indexOf('tapped = true;') < choose.indexOf('await checkChain()'), 'tapped before the census wait');
});
