// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SEAT'S HOLD FOR A FINAL MARK OUTLASTS THE TEST (kanban #7739): a seat gives the hold up 5 s of real time after it began (verify.js
// HELD_FINAL_ASK_MS), which a slow machine spends before the test has fed the seat. Imported first, for a file whose subject lies inside the hold.
process.env.ARENA_HELD_FINAL_ASK_MS = String(24 * 3600e3);   // the seat caps it at a quarter of the round's objection window
