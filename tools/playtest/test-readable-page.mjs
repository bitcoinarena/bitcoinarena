// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import test from "node:test"; import assert from "node:assert/strict";
import { readable } from "./daily.mjs";
// owner 2026-12-20 (second ask): the wording is now "in the lobby/in the game on <seat> · wallet · page" (test-readable-page2.mjs)
test("a PAGE snapshot shows the page body, not the header bar", () => {
  const l = "#5112 20:23:10Z 200s A PAGE https://seat2.testnet.bitcoinarena.io/site/ :: ♥ Donate Docs Feedback Get 300 sats UI 2026.2.0-rc.5 ← 0 sat ⚙ ☰ 0 sat ⚙ ☰ BITCOIN ARENA Orange Pill Run Not open yet";
  assert.equal(readable(l), "A: in the lobby on seat2 · wallet 0 sat · Orange Pill Run Not open yet");
  const p = "#5112 19:49:26Z 380s B PAGE https://seat2.testnet.bitcoinarena.io/play/8fec16 :: Rock Paper Scissors 100 sat Back to the lobby Round 8fec16cf · You ✋ Paper Opponent ✊ Rock You win";
  assert.equal(readable(p), "B: in the game on seat2 · Round 8fec16cf · You ✋ Paper Opponent ✊ Rock You win");
});
