// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4753 (audit wf20 c1-game-attest-2) (malicious market author; gap in #3316 for the MARKET sandbox): a market's own code passes the market check and
// reads the bit pattern of a NaN made at run time - 0xfff8.. on x64, 0x7ff8.. on arm64 - so its drawn seats sign by CPU architecture.
// The game-core sandbox refuses float bytes since #3316/#4180; the market sandbox (market-sandbox.js) does not.
// SAFE: market code that reads a float's bytes is refused (by the check or by the sandbox), never answers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'acorn';
import { checkMarketCode } from '../../arena-protocol/src/market-check.js';
import { runMarketCode } from '../src/market-sandbox.js';
import { runSourceOnce } from '../src/market-test.js';

const CODE = `function decide(reads, market) {
  const zero = market.outcomes.length - market.outcomes.length;
  const floats = new Float64Array(1);
  floats[0] = zero / zero;
  const bytes = new Uint8Array(floats.buffer);
  const top = bytes[7];
  if (top >= 128) {
    return market.outcomes[0];
  }
  return market.outcomes[1];
}`;

test('market code that reads the NaN bits of the CPU is refused, not run to an outcome', async () => {
  const check = checkMarketCode(CODE, parse);
  const run = await runMarketCode({ code: CODE, reads: {}, market: { outcomes: ['Yes', 'No'] } });
  // the whole path a drawn seat takes (runSourceOnce: check again, reads, sandbox), with no reads
  const once = await runSourceOnce({ kind: 2, code: CODE, reads: [], rule: 0 }, { outcomes: ['Yes', 'No'] }, { read: async () => ({ reads: {} }), run: async (x) => runMarketCode({ ...x, code: CODE }) });
  console.log(`  check ok=${check.ok}; sandbox answered ${JSON.stringify(run)} on ${process.arch}; seat path ${JSON.stringify(once)}`);
  assert.ok(!(check.ok && run.ok), `the market answers ${JSON.stringify(run.out)} on ${process.arch} - the other outcome on the other architecture`);
});
