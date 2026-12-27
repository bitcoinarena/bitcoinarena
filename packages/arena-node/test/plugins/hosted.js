// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE GAMES A TEST NODE HOSTS (kanban #202): nextblock, as the reference launcher (src/main.js) hands it. A node given
// none hosts none (§0A.4), so every test node that opens rounds is handed this - or its own list, where a test is about
// which games a node hosts.
import { NEXTBLOCK } from '../../../nextblock/plugin/nextblock.js';
import { sandboxFor } from '../../src/core-sandbox.js';

// LOADED ONCE PER TEST FILE, WHEN A SEAT FIRST READS THE LIST (kanban #7738): a seat's start checks each core in its sandbox and
// throws the sandbox away, about 0.3 processor seconds a start. One loaded here already is found, and no seat loads it again.
// The first load of a core fixes its options: a test that wants its own calls sandboxFor before it reads this list.
let loaded = false;
export const HOSTED = Object.defineProperty([], 0, { enumerable: true, get: () => {
  if (!loaded) { for (const core of NEXTBLOCK.cores.values()) sandboxFor(core); loaded = true; }
  return NEXTBLOCK;
} });
export { NEXTBLOCK_GAME_ID } from '../../../nextblock/plugin/nextblock.js';
