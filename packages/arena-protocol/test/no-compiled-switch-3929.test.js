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
// RULED #4454 (comment 13606), the same kind: dkg-attempts.js MARKET_KEY_WINDOW_FROM_MS (#4427) and CLAIM_KEY_ATTEMPT_CLOCK_FROM_MS (#4095,
// ruling #4440) are the 1.9 line's cut-overs, read only for rounds below 40 - a round of 40+ runs the new rules with no date read (held below).
// RULED #4456 (comment 13617), the same: early-reseat-seat.js EARLY_RESEAT_FROM_MS (#4455) guards only tables of protocol below 40.
// RULED #5109 (comment 14897), the same kind: 1.9's gates of the three fixes 2.0 runs at protocol 42 - its protocol 39 (#3864, the certified
// price sample), its protocol 34 (#3801, federation-record.js SIGNED_GUARDIAN_HEIGHT) and GATEWAY_LN_PROOF_FROM (#3739) - are 1.9 history:
// carried as 1.9 ships them, read only for rounds below 40 (a round of 39 certifies its prices as on 1.9), never for a 2.0 seating or body.
// RULED #6202 (comment 22024), another kind: key-epochs.js KEY_EPOCH_SLOTS_FROM_MS is no switch between two rules but the fixed moment from which
// the slots of the key epochs are counted, the same in every seat; it is never moved.
// Should 1.9 move any of these dates, 2.0 moves with it in the same turn.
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

test('#4454 the two carried 1.9 dates are read only below protocol 40: a 40 round runs the new rules before them', async () => {
  const d = await import('../../arena-node/src/dkg-attempts.js');
  assert.equal(d.MARKET_KEY_WINDOW_FROM_MS, Date.UTC(2026, 11, 7, 12, 0, 0));
  assert.equal(d.CLAIM_KEY_ATTEMPT_CLOCK_FROM_MS, Date.UTC(2026, 11, 14, 12, 0, 0));
  const before = d.CLAIM_KEY_ATTEMPT_CLOCK_FROM_MS - 86_400_000, after = d.CLAIM_KEY_ATTEMPT_CLOCK_FROM_MS + 86_400_000;
  const clockFromMs = d.CLAIM_KEY_ATTEMPT_CLOCK_FROM_MS;
  // the attempt clock (#4095): a 40 (and 41) round before the date runs it; a 39 round before it does not, after it does
  for (const v of [40, 41]) {
    assert.equal(d.attemptClockRules(before, clockFromMs, v), true, `version ${v} before the date`);
    assert.ok('windowsEndByMs' in d.attemptTimingOf({ seatingCloseMs: before - 600_000, entryCloseMs: before, begunAtMs: before - 590_000, protocolVersion: v, clockFromMs }));
  }
  assert.equal(d.attemptClockRules(before, clockFromMs, 39), false, 'version 39 before the date: the old rule, as a 1.9 seat');
  assert.equal(d.attemptClockRules(after, clockFromMs, 39), true, 'version 39 after the date: the new rule, as a 1.9 seat');
  assert.ok(!('windowsEndByMs' in d.attemptTimingOf({ seatingCloseMs: before - 600_000, entryCloseMs: before, begunAtMs: before - 590_000, protocolVersion: 39, clockFromMs })));
  // a key formed in an allowed attempt but kept locally past the cut-off: VOID by the old rule (39 before the date), live at 40
  const cut = before - 30_000;
  assert.equal(d.claimKeyFormedLate({ entryCloseMs: before, formedAtMs: cut + 5_000, formedWindowEndMs: cut - 1_000, clockFromMs, protocolVersion: 39 }), true);
  assert.equal(d.claimKeyFormedLate({ entryCloseMs: before, formedAtMs: cut + 5_000, formedWindowEndMs: cut - 1_000, clockFromMs, protocolVersion: 40 }), false);
  // the market key window (#4427): the date is not read at 40
  assert.equal(d.runsTwoZeroClock(40), true); assert.equal(d.runsTwoZeroClock(39), false); assert.equal(d.runsTwoZeroClock(null), false);
  const server = readFileSync(join(ROOT, 'arena-node/src/server.js'), 'utf8');
  assert.match(server, /if \(w && !runsTwoZeroClock\(contract\.protocolVersion\) && !\(Number\(w\.startMs\) >= marketKeyWindowFromMs\(\)\)\) w = null;/, 'server.js reads the market key date only below 40');
});

test('#4456 the early reseat date is read only for tables below protocol 40', async () => {
  const r = await import('../../arena-node/src/early-reseat-seat.js');
  assert.equal(r.EARLY_RESEAT_FROM_MS, Date.UTC(2026, 11, 6, 9, 0, 0));
  assert.equal(r.tableRunsTwoZero({ protocolVersion: 40 }), true); assert.equal(r.tableRunsTwoZero({ protocolVersion: 41 }), true);
  assert.equal(r.tableRunsTwoZero({ protocolVersion: 39 }), false); assert.equal(r.tableRunsTwoZero(null), false);
  const src = readFileSync(join(ROOT, 'arena-node/src/early-reseat-seat.js'), 'utf8');
  assert.match(src, /if \(typeof blockTimeAt === 'function' && !tableRunsTwoZero\(contract\)\) \{/, 'the date is read only for a table below 40');
});

test('#5109 the 1.9 gates of the three held fixes are history: 39 only for a 1.9 round, GATEWAY_LN_PROOF_FROM and SIGNED_GUARDIAN_HEIGHT read by no 2.0 rule', async () => {
  const c = await import('../src/constants.js');
  // #3864: 1.9's 39 as on 1.9; 40 and 41 (live on 2.0 before it) unchanged; 2.0's 42 and on
  assert.equal(c.CERTIFIED_SAMPLE_VERSION, 39); assert.equal(c.HELD_FIXES_VERSION, 42);
  assert.deepEqual([38, 39, 40, 41, 42, 43].map((v) => c.certifiesPrices(v)), [false, true, false, false, true, true]);
  // #3739: 1.9's cut-over table, carried byte for byte, and the 2.0 gateway watch reads the version in force instead
  const g = await import('../src/gateway-claim.js');
  assert.deepEqual({ ...g.GATEWAY_LN_PROOF_FROM }, { mainnet: 0, testnet4: 169488, regtest: 0 });
  const watch = readFileSync(join(ROOT, 'arena-node/src/gateway-watch.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  assert.doesNotMatch(watch, /GATEWAY_LN_PROOF_FROM|gatewayLnProofRequired\b/, 'the 2.0 gateway seating reads 1.9\'s cut-over');
  assert.match(watch, /lnProofRequiredAt/);
  // #3801: 1.9's height table (all null) is in the history above, and the 2.0 body reads the version in force instead
  const f = await import('../src/federation-record.js');
  assert.deepEqual({ ...f.SIGNED_GUARDIAN_HEIGHT }, { mainnet: null, testnet4: null, regtest: null });
  assert.equal(HISTORY['arena-protocol/src/federation-record.js:SIGNED_GUARDIAN_HEIGHT'], 'Object.freeze({ mainnet: null, testnet4: null, regtest: null })');
  const records = readFileSync(join(ROOT, 'arena-node/src/federation-records.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  assert.doesNotMatch(records, /listsSignedGuardians\(|SIGNED_GUARDIAN_HEIGHT/, 'the 2.0 federation record body reads 1.9\'s height');
  assert.match(records, /listsSignedGuardiansAt\(/);
});
