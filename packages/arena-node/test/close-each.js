// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5164: a test's cleanup runs every close even when one of them throws, or the seats after it stay up and hold the
// test file open. The first close error is reported only when the test itself did not fail (`failed`): a close error must
// not replace the error that says why the test failed. A falsy entry (a seat that never started) is skipped.
export async function closeEach(closers, failed = false) {
  let err;
  for (const close of closers) if (close) try { await close(); } catch (e) { err ??= e; }
  if (err && !failed) throw err;
}
