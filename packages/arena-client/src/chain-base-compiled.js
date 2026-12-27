// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WRITTEN BY tools/chain-base.mjs (kanban #6017): the header chain the page ships, per network id - { sha256, headers } of the file
// chain-<sha256>.bin beside the page's arena-client.js. Empty: no file is shipped, and a client with no chain of its own reads one seat whole.
export const CHAIN_BASES = Object.freeze({
 "1060078b1d4458b32c47aa68279f2260ad8e731ae365ce3f22260dbdc92d7a15": {
  "sha256": "4f60a1260dc7e18e3335ce549265880cbcfcda30e532de6113537e2b8fd405c8",
  "headers": 14340
 }
});
