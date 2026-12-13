// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A v2 GAME PACKAGE'S ASSETS, TAKEN FROM THE SEAT THAT HANDS IT OVER (kanban #3975, spec §25B.3). Apart from plugin-package.js, which an older
// build's copy (audit a8-1-1) loads without the network modules this one reads with.
import { createHash } from 'node:crypto';
import { PACKAGE_FORMAT_V2, MAX_ASSET_BYTES, MAX_ASSETS_BYTES, MAX_PACKAGE_ASSETS, assetEntryRefusal } from './plugin-check.js';
import { bytesUpTo } from './peer-read.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const b64 = (b) => Buffer.from(b).toString('base64');

/**
 * A v2 PACKAGE'S ASSET BODIES, FETCHED FROM THE SEAT THAT HANDED IT OVER (kanban #3975): each listed asset from `${from}/asset/<hash>`, read up
 * to its listed size (at most MAX_ASSET_BYTES, all of them at most MAX_ASSETS_BYTES), held to its hash here; one that does not come or does
 * not hash is a refusal (throws). A v1 package is answered as it is.
 */
// `totalMs` (kanban #4556): one deadline for all of a package's assets - 1024 assets each served just under `ms` held one take for ~17 h
export const ASSETS_TOTAL_MS = 180000;
export async function withAssetsFrom(pkg, from, { fetch: f = fetch, ms = 60000, totalMs = ASSETS_TOTAL_MS } = {}) {
  const until = Date.now() + totalMs;
  if (!pkg || pkg.format !== PACKAGE_FORMAT_V2) return pkg;
  if (!Array.isArray(pkg.assets)) throw new Error('its assets are not a list');
  if (pkg.assets.length > MAX_PACKAGE_ASSETS) throw new Error(`it lists ${pkg.assets.length} assets, more than the ${MAX_PACKAGE_ASSETS} a seat hosts for one game`);   // before any fetch
  let total = 0;
  const assets = [];
  for (const a of pkg.assets) {
    const bad = assetEntryRefusal(a);
    if (bad) throw new Error(bad);
    total += a.size;
    if (total > MAX_ASSETS_BYTES) throw new Error(`its assets are more than the ${MAX_ASSETS_BYTES} bytes a seat hosts for one game`);
    const left = until - Date.now();
    if (left <= 0) throw new Error(`its assets did not all come within ${totalMs} ms`);
    const r = await f(`${String(from).replace(/(?<!\/)\/+$/, '')}/asset/${a.hash}`, { signal: AbortSignal.timeout(Math.min(ms, left)) });
    if (!r.ok) throw new Error(`asset ${a.hash.slice(0, 16)}: that seat answered ${r.status}`);
    const body = await bytesUpTo(r, Math.min(a.size, MAX_ASSET_BYTES));
    if (body.length !== a.size || sha(body) !== a.hash) throw new Error(`asset ${a.hash.slice(0, 16)}: the bytes that seat served are not the file it is named by`);
    assets.push({ ...a, body: b64(body) });
  }
  return { ...pkg, assets };
}
