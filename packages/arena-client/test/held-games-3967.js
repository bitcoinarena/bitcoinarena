// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A TEST'S PAGE THAT HAS READ ITS GAMES (kanban #3967): from 2.0 a page knows a game only from the signed manifest a node served and
// lists it only by the verified census (game-registry.js, game-listing.js). A test of a join or a market that is not about the games read
// imports this first: every manifest the pinned apps and the test plugins ship is held, and the census lists every held game - as after
// fetchGames on a network whose census hosts them all. committee.js is imported here first, so its own census source does not come after.
import '../src/committee.js';
import { readdirSync, existsSync } from 'node:fs';
import { holdManifest, heldGames, setListingCensus } from '../../arena-protocol/src/game-registry.js';
import { fromHex } from '../../arena-protocol/src/hash.js';

// every manifest held here, for a test that also holds them in the BUILT bundle's own registry (bundle-shim-1447.mjs, kanban #3919)
export const HELD_MANIFESTS = [];
const dirs = ['nextblock/plugin', 'rock-paper-scissors/plugin', 'btc-updown/plugin', 'arena-node/test/fixtures/hello-world' /* kanban #4026: the in-repo fixture */,
  'arena-node/test/plugins/market', 'arena-node/test/plugins/updown', 'arena-node/test/plugins/rps', 'arena-node/test/plugins/tally']
  .map((d) => new URL(`../../${d}/`, import.meta.url)).filter((u) => existsSync(u));
for (const u of dirs) for (const f of readdirSync(u).filter((x) => x.endsWith('.js'))) {
  let mod; try { mod = await import(new URL(f, u).href); } catch { continue; }
  for (const [k, v] of Object.entries(mod)) {
    try {
      const m = /MANIFEST.*_HEX$/.test(k) && typeof v === 'string' ? v
        : k === 'KNOWN_GAME' && v && typeof v.manifestHex === 'string' ? v.manifestHex
          : v && typeof v === 'object' && v.manifest && v.manifest.gameDevPubkey ? v.manifest
            : v && typeof v === 'object' && v.registration && v.registration.manifest ? v.registration.manifest : null;
      if (m !== null) { holdManifest(m); HELD_MANIFESTS.push(m); }
    } catch { /* not a manifest of this build */ }
  }
}
const ROWS = Array.from({ length: 7 }, (_, i) => new Uint8Array(32).fill(0xe0 + i));
setListingCensus(() => ({ entries: ROWS.map((pubkey) => ({ pubkey, bondSats: 100n, roles: ['game', 'settlement'], hostedGames: heldGames().map((g) => fromHex(g.id)) })) }));
