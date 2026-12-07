// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #2869 (measured 2026-11-15 23:46Z, round ac3f97a3): second-host seats 4 and 5 refused a market order's locks with "this signer node holds no
// claim key for that round" - their run ended "no key after 30 runs" while committee seats restarted, and nothing ran it again. The key's one
// reader (claimKeyOf, which the lock, fee-lock, handout and /claim-key checks use) now starts a new run when it holds no key, at most once a
// CLAIM_KEY_AGAIN_MS per committee after a run gave up, never for a committee the node is not on, never twice at once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
const fn = (name) => { const a = src.indexOf(`  function ${name}(`); assert.ok(a > 0, name); return src.slice(a, src.indexOf('\n  }\n', a)); };

test('#2869 a claim key asked for and not held is made again; a run that gave up is noted, and runs again at most once a minute', () => {
  const of = fn('claimKeyOf');
  assert.match(of, /if \(held && held\.ok\) return held\.pool\.groupPublicKey;/);
  assert.match(of, /if \(r\) claimKeyAgain\(rid\);/, 'not held: a new run is asked');
  const again = fn('claimKeyAgain');
  assert.match(again, /dkg\.epochFor\(/, 'only a committee this node is on');
  assert.match(again, /claimKeyRuns\.has\(key\) \|\| Date\.now\(\) - \(claimKeyGaveUp\.get\(key\) \|\| 0\) < CLAIM_KEY_AGAIN_MS/, 'not while one runs, not within a minute of a give-up');
  assert.match(again, /makeClaimKey\(rid\)/);
  const make = fn('makeClaimKey');
  assert.match(make, /claimKeyGaveUp\.set\(key, Date\.now\(\)\)/, 'a give-up is noted');
  assert.match(make, /claimKeyRuns\.delete\(key\);\n\s+claimKeyGaveUp\.set/, 'and the committee is free to run again');
});

// KANBAN #4473: makeClaimKey returned early (a table not wanted here, an epoch FAILED here (#4455), the key already held) without
// starting a run, so claimKeyAgain's guard never engaged - live, 350 "asked for and not held - made again" lines in ~10 min with no run,
// and stallTable called on every ask of a FAILED epoch. makeClaimKey now answers whether it started a run; claimKeyAgain logs only a run
// started, and an ask that started none waits CLAIM_KEY_AGAIN_MS like a give-up.
const body = (name) => { const s = fn(name); return s.slice(s.indexOf('{') + 1); };
function harness({ wanted = true, failed = false, held = false } = {}) {
  const logs = [], stalls = [];
  const env = {
    claimKeyFor: null, claimKeyRuns: new Set(), claimKeyGaveUp: new Map(), CLAIM_KEY_AGAIN_MS: 60000,
    round: { get: () => ({ contract: [1] }) },
    decodeRoundContract: () => ({ nodes: ['a'] }),
    tableAnchorOf: () => ({ anchorId: 'T' }),
    wantedTables: new Set(wanted ? ['T'] : []),
    toHex: (x) => String(x),
    dkg: { canDeal: true, qualified: true, epochFor: () => ({ ok: true, epochId: 'E', keyEpoch: 0 }),
      signerNodeFor: () => ({ ok: held }), epochFailed: () => failed },
    stallTable: async () => { stalls.push(1); },
    console: { log: (m) => logs.push(m) },
  };
  const names = Object.keys(env);
  const make = new Function(...names, `return function makeClaimKey(rid) {${body('makeClaimKey')}\n  };`)(...names.map((n) => env[n]));
  // the run itself is not under test: the first line past the guards is claimKeyRuns.add - stop there
  const makeStub = (rid) => { try { return make(rid); } catch (e) { if (e && e.stop) return true; throw e; } };
  env.claimKeyRuns.add = function (k) { const e = new Error('started'); e.stop = true; Set.prototype.add.call(this, k); throw e; };
  const again = new Function(...names, 'makeClaimKey', `return function claimKeyAgain(rid) {${body('claimKeyAgain')}\n  };`)(...names.map((n) => env[n]), makeStub);
  return { again, logs, stalls, env };
}

test('#4473 an ask that starts no run logs nothing and waits a minute: unwanted table, FAILED epoch, key held', () => {
  for (const c of [{ wanted: false }, { failed: true }, { held: true }]) {
    const h = harness(c);
    for (let i = 0; i < 50; i++) h.again(new Uint8Array([1]));
    assert.equal(h.logs.filter((l) => /made again/.test(l)).length, 0, JSON.stringify(c));
    assert.ok(h.stalls.length <= 1, `stallTable at most once a minute: ${h.stalls.length}`);
  }
});

test('#4473 an ask that starts a run still logs "made again" once', () => {
  const h = harness();
  for (let i = 0; i < 5; i++) h.again(new Uint8Array([1]));
  assert.equal(h.logs.filter((l) => /made again/.test(l)).length, 1);
});
