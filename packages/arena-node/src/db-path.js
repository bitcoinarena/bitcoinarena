// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE DATABASE A NODE OPENS WHEN NONE IS NAMED (kanban #4854, prepub H-07). `node src/main.js [port]` used to open `round.db` in the
// working directory - inside the repository for anyone who ran it from a checkout, with the node's secrets beside it (.sync-key,
// .owner.json, .operator-tokens.json). Now, in this order:
//   - a database named on the command line (run.js names arena.conf's; every installed seat starts that way): that one;
//   - a round.db already in the working directory: that one, where it is - an existing install's database is never moved;
//   - ARENA_DATA_DIR set: round.db in it;
//   - otherwise round.db in $XDG_DATA_HOME/bitcoin-arena (~/.local/share/bitcoin-arena), outside any checkout.
import { join, resolve } from 'node:path';

/** -> { path, dir|null, kept }: `dir` is the directory to make (0700) before opening, `kept` true when an existing ./round.db is used. */
export function defaultDbPath({ arg, env = {}, cwd, home, exists }) {
  if (arg) return { path: arg, dir: null, kept: false };
  if (exists(resolve(cwd, 'round.db'))) return { path: 'round.db', dir: null, kept: true };
  const dir = env.ARENA_DATA_DIR ? resolve(cwd, env.ARENA_DATA_DIR)
    : join(env.XDG_DATA_HOME ? resolve(cwd, env.XDG_DATA_HOME) : join(home, '.local', 'share'), 'bitcoin-arena');
  return { path: join(dir, 'round.db'), dir, kept: false };
}
