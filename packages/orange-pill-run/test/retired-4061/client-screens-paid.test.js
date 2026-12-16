// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// RETIRED ON 2.0 (kanban #4061, ruling 13778): the intro's paid entry (the wallet pays a fee) - every round is free; kept as the reference, not run.
// kanban #3251, #3265: the intro's and result's lines, the Play button's reasons, the signed calls and the entry paid in the background.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { introModel, resultModel, entryLine, myBest, fmtLeft } from "../client/src/screens.js";
import { makeApi } from "../client/src/api.js";
import { createEntry, entryOf, attemptOf } from "../client/src/entry.js";
import { RULES } from "../client/src/rules.js";

const T0 = Date.parse("2026-11-23T10:00:00Z");
const round = (o = {}) => ({ id: "2026-11-23", number: 1, test: false, phase: "open", startMs: Date.parse("2026-11-23T00:00:00Z"), endMs: Date.parse("2026-11-24T00:00:00Z"),
  entrySats: 100, maxAttempts: 5, bountySats: 2500, best: { score: 1234, timeS: 41.25, name: "alice" }, ...o });
const me = (o = {}) => ({ ok: true, name: "bob", rowKey: "kb", used: 2, maxAttempts: 5, x: null, placed: false, attempts: [
  { attempt: "a1", state: "scored", score: { total: 700, timeS: 50 } }, { attempt: "a2", state: "scored", score: { total: 980, timeS: 44 } }], ...o });
test("#3265 a new, empty wallet whose welcome is on its way may play at once", () => {
  const b = introModel({ nowMs: T0, round: round(), me: me({ used: 0, attempts: [] }), board, wallet: W({ balance: { sats: 0 }, welcomeComing: true }) }).button;
  assert.equal(b.disabled, false);
  assert.match(b.why, /welcome sats are on their way/);
  const b2 = introModel({ nowMs: T0, round: round(), me: null, board, wallet: W({ balance: null, welcomeComing: true }) }).button;
  assert.equal(b2.disabled, false);
});

test("#3251 the wallet pays from one federation, the fee on top: 100 sat is not enough, sats on their way are; the top-up offer", async () => {
  const { payableOf } = await import("../client/src/screens.js");
  const w = (balance, o = {}) => W({ balance, ...o });
  // the owner's case: "100 sat ⇄" in the bar, all of it still merging in - even once landed it cannot pay 100 + the fee: said, with the top-up
  let m = introModel({ round: round(), me: me(), board, wallet: w({ sats: 0, total: 100, coming: 100, best: 0, payable: null }, { canTopUp: true }), nowMs: T0 });
  assert.equal(m.button.disabled, true); assert.equal(m.button.why, "You need about 103 sats - get 300 free sats"); assert.deepEqual(m.topUp, { label: "Get 300 free sats" });
  // 300 merging in: Play stays on, the entry is paid in the background once they land
  m = introModel({ round: round(), me: me(), board, wallet: w({ sats: 0, total: 300, coming: 300, best: 0, payable: null }, { canTopUp: true }), nowMs: T0 });
  assert.equal(m.button.disabled, false); assert.equal(m.button.why, "Your sats are on their way - they pay the entry while you play.");
  // exactly 100 spendable in a non-lobby federation, the gateway's fee read: 97 payable - short, with the faucet's top-up
  m = introModel({ round: round(), me: me(), board, wallet: w({ sats: 100, total: 100, coming: 0, best: 100, payable: 97 }, { canTopUp: true }), nowMs: T0 });
  assert.equal(m.button.disabled, true); assert.equal(m.button.why, "You need about 103 sats - get 300 free sats"); assert.deepEqual(m.topUp, { label: "Get 300 free sats" });
  // the top-up asked: Play on
  m = introModel({ round: round(), me: me(), board, wallet: w({ sats: 100, total: 100, coming: 0, best: 100, payable: 97 }, { canTopUp: true, topUpComing: true }), nowMs: T0 });
  assert.equal(m.button.disabled, false); assert.equal(m.topUp, undefined);
  // 300 in another federation, 0 in the lobby's: paid from there
  assert.equal(payableOf(w({ sats: 300, total: 300, coming: 0, best: 300, payable: 296 }), 100).state, "ok");
  // two federations of 60 each: 120 in all, but one payment cannot leave from both
  assert.equal(payableOf(w({ sats: 120, total: 120, coming: 0, best: 60, payable: 57 }), 100).state, "short");
  // payable not read yet: 100 is short of 100 + the guessed fee, 103 is enough
  assert.deepEqual(payableOf(w({ sats: 100, best: 100 }), 100), { state: "short", need: 103 });
  assert.equal(payableOf(w({ sats: 103, best: 103 }), 100).state, "ok");
  // no faucet around: the plain reason, no button
  m = introModel({ round: round(), me: me(), board, wallet: w({ sats: 100, best: 100, payable: 97 }), nowMs: T0 });
  assert.match(m.button.why, /^Your balance is too low: you need about 103 testnet sats/); assert.equal(m.topUp, undefined);
});

