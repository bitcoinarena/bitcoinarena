// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6048: page n8p (2026-12-21, live 31 min) carried a new federation list in arena-client.js and the old one inlined in
// verify.html, which is the login page: the login handed a new wallet to a federation whose welcome the seat page then refused.
// The committed page files must say the same about who takes deposits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { KNOWN_GOOD_FEDERATIONS, takesDeposits } from '../../arena-protocol/src/known-federations.js';

const ui = new URL('../../../src/arena-ui/', import.meta.url);
const live = Object.keys(KNOWN_GOOD_FEDERATIONS).filter((id) => KNOWN_GOOD_FEDERATIONS[id].network === 'testnet4');   // the regtest stand-in's id is computed, not written

for (const file of ['arena-client.js', 'verify.html']) {
  test(`${file} names the same federations without new deposits as the source (#6048)`, () => {
    const text = readFileSync(new URL(file, ui), 'utf8');
    for (const id of live) {
      const at = text.indexOf(id);
      assert.ok(at >= 0, `${file} does not list ${id.slice(0, 8)}`);
      const entry = text.slice(at, text.indexOf('})', at));
      assert.equal(/noNewDeposits:\s*(true|!0)/.test(entry), !takesDeposits(id), `${file}: ${id.slice(0, 8)}`);
    }
  });
}
