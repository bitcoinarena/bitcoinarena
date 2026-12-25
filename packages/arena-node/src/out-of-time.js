// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT A SLOW MACHINE REFUSES AND A LATER ASK MAY NOT (kanban #7586): a deadline of the sandbox or of the trial, or another trial's thread
// still running. A core that spins reads the same, so the asking is bounded (late-games.js).
// Imports nothing: plugin-package.js reads it, and must load where no node_modules are (audit-hosting-a8-1-1.test.js).
const OUT_OF_TIME = /did not (?:stop|finish|compile) within \d+ ms|compile was stopped by the machine|an earlier trial's core thread is still ending|did not all pass within \d+ ms/;
export const outOfTime = (why) => OUT_OF_TIME.test(String(why));
