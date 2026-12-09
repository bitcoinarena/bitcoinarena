// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE HIGHEST PROTOCOL VERSION A GAME VERSION SPEAKS (kanban #4502, RULED 2026-12-09 comment 13892 point 1): a network's newest version is a ceiling, not a
// demand on every game - a seat writes and takes a game's rounds at min(the newest the network has activated, this). Read from the game's signed manifest
// where it names it (maxProtocolVersion), else from the apps pin (apps.lock.json protocolMost: the pinned client library's SUPPORTED list), never guessed;
// null - no ceiling - for a game neither names.
import { readFileSync } from 'node:fs';

let pinned = null;
const table = () => {
  if (pinned) return pinned;
  pinned = new Map();
  try {
    const lock = JSON.parse(readFileSync(new URL('../../../apps.lock.json', import.meta.url), 'utf8'));
    for (const [k, v] of Object.entries((lock && lock.protocolMost) || {})) if (Number.isInteger(v)) pinned.set(String(k), v);
  } catch { /* no pin here: no ceiling */ }
  return pinned;
};

/** `manifest` { gameName, version, maxProtocolVersion? } -> the highest version it speaks, or null. */
export function protocolMostOf(manifest) {
  if (!manifest) return null;
  if (Number.isInteger(manifest.maxProtocolVersion)) return manifest.maxProtocolVersion;
  const v = table().get(`${manifest.gameName}@${manifest.version}`);
  return Number.isInteger(v) ? v : null;
}
