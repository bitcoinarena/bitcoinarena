// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1447 (2026-11-11): fetchDonationSet out of the BUILT page bundle the page loads (src/arena-ui/arena-client.js, or BUNDLE=<path>), evaluated as a classic script; results copied into this realm
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const src = readFileSync(process.env.BUNDLE || new URL("../../../src/arena-ui/arena-client.js", import.meta.url), "utf8");
const ctx = vm.createContext({ console, crypto: globalThis.crypto, fetch: (...a) => globalThis.fetch(...a), TextEncoder, TextDecoder, setTimeout, clearTimeout, AbortSignal, AbortController, URL, Uint8Array, BigInt, Promise, atob, btoa, queueMicrotask, structuredClone, performance });
ctx.window = ctx; ctx.globalThis = ctx; ctx.self = ctx;
ctx.Uint8Array = Uint8Array; ctx.Array = Array;
// THE BUNDLE'S OWN GAME REGISTRY HOLDS THE TEST'S GAMES (kanban #3967 -> #3919): since 3688a87f9 a page knows a game only from a manifest it
// holds, and the bundle evaluated here has its own registry, apart from the one held-games-3967.js fills in this realm. Its holdManifest
// is reached through a hook put beside the function, and every manifest held-games-3967.js held is held there too.
const hooked = src.replace('\nfunction holdManifest(manifest) {', '\nglobalThis.__holdManifest = (m) => holdManifest(m);\nfunction holdManifest(manifest) {');
if (hooked === src) throw new Error('the bundle has no holdManifest: rebuild it (node packages/arena-client/tools/bundle.js)');
vm.runInContext(hooked + '\n;globalThis.ARENACLIENT = ARENACLIENT;', ctx);
const { HELD_MANIFESTS } = await import('./held-games-3967.js');
for (const m of HELD_MANIFESTS) { try { ctx.__holdManifest(m); } catch { /* not a manifest of this bundle's build */ } }
const home = (x) => (x instanceof ctx.Uint8Array ? new Uint8Array(x) : Array.isArray(x) || (x && x.constructor === ctx.Array) ? Array.from(x, home) : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, home(v)])) : x);
export const fetchDonationSet = async (...a) => home(await ctx.ARENACLIENT.fetchDonationSet(...a));
