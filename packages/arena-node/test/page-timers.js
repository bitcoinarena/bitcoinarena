// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5225: a page script run in a vm sandbox (the built hosted OPR script) has no stop of its own. Its game loop's
// requestAnimationFrame chain runs until the run's last tick, and after the run it polls the seats for minutes; each live timer
// keeps the test file's process up long after its last test. These are the sandbox's timers: every one the script sets is
// cleared when test `t` ends, and none is set after.
export function pageTimers(t) {
  const live = new Set();
  let ended = false;
  const set = (f, ms, ...args) => {
    if (ended) return undefined;
    const id = setTimeout(() => { live.delete(id); f(...args); }, ms);
    live.add(id);
    return id;
  };
  const clear = (id) => { live.delete(id); clearTimeout(id); };
  t.after(() => { ended = true; for (const id of live) clearTimeout(id); live.clear(); });
  return { setTimeout: set, clearTimeout: clear, requestAnimationFrame: (f) => set(() => f(Date.now()), 5) };
}
