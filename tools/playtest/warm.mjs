// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE GAME'S FILES ALREADY THERE (kanban #7581): a play page asks its own round's node, which is not known before the tap, so no earlier visit warms the
// browser's cache for it. The files are named by their hash and the page checks every byte, so the test holds a copy and hands it over itself: nothing
// of the game downloads in the run. The browser's own cache is off while such a route stands, so the run's other files are fetched again.
import { readFileSync } from 'node:fs';

export const ASSET = /\/asset\/([0-9a-f]{64})$/;
/** `dir` holds <hash> files and types.json {hash: content type}. -> { n, bytes }, counted as they are served. */
export async function warmRoute(ctx, dir, { read = readFileSync } = {}) {
  const types = JSON.parse(String(read(`${dir}/types.json`))), served = { n: 0, bytes: 0 };
  await ctx.route(ASSET, (route) => {
    const h = ASSET.exec(route.request().url())[1];
    if (!types[h]) return route.continue();
    const body = read(`${dir}/${h}`); served.n++; served.bytes += body.length;
    return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': types[h] }, body });
  });
  return served;
}
