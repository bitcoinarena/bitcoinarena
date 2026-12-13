// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// PREPUB K-21 (kanban #4877): the installer prints its one-time setup link (?t=<token>) to stdout, and the launchers send stdout to a log
// file (~/.cache/bitcoin-arena-node-setup.log, installer.log) made with the default umask - readable by every user of the machine. When
// the output is a regular file, it is made the owner's alone (0600); a terminal or a pipe is left as it is.
import { fstatSync, fchmodSync } from 'node:fs';

/** Make the file behind descriptor `fd` mode 0600 when it is a regular file. -> true when it did. */
export function keepOutputPrivate(fd) {
  try {
    if (!Number.isInteger(fd) || fd < 0 || process.platform === 'win32') return false;
    if (!fstatSync(fd).isFile()) return false;
    fchmodSync(fd, 0o600);
    return true;
  } catch { return false; }
}
