// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PAGE SCRIPTS BUILT FROM SOURCE (kanban #5017): each one src/arena-ui serves, the tool that builds it, its dist copy (null: none) and
// whether the tool needs esbuild. The freshness test and the release page (tools/release/page-bundle.mjs) both read this list, so they
// compare the same files: the release page's own list lacked arena-nostr.js. Paths are from the repository root.
export const ESBUILD = 'packages/arena-client/node_modules/esbuild/bin/esbuild';

export const PAGE_BUILDS = [
  { name: 'arena-client.js', tool: 'packages/arena-client/tools/bundle.js', dist: 'packages/arena-client/dist/arena-client.js', esbuild: false },
  { name: 'arena-curve.js', tool: 'packages/arena-client/tools/bundle-curve.js', dist: 'packages/arena-client/dist/arena-curve.js', esbuild: true },
  { name: 'blwp-core.js', tool: 'packages/nextblock/tools/bundle.js', dist: 'packages/nextblock/dist/blwp-core.js', esbuild: false },
  // kanban #4141: the Nostr login (#3878's seed fix shipped without a rebuild on 1.9)
  { name: 'arena-nostr.js', tool: 'packages/arena-client/tools/bundle-nostr.js', dist: 'packages/arena-client/dist/arena-nostr.js', esbuild: true },
  // kanban #3999, #4895, #5098: the self-contained login and wallet-frame pages, each one inline script (no dist copy)
  { name: 'verify.html', tool: 'packages/arena-client/tools/bundle-verify.js', dist: null, esbuild: true },
  { name: 'wallet.html', tool: 'packages/arena-client/tools/bundle-wallet.js', dist: null, esbuild: true },
];
