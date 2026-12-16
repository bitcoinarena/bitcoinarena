// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE WALLET FRAME'S PAGE, WRITTEN (kanban #4895; shared helper kanban #5098): src/wallet-page.js bundled by esbuild into one iife, put inline into src/wallet-page.html,
// written to src/arena-ui/wallet.html - one file next to the login page (verify.html), held to the release's strict policy like it (the release
// build puts the policy first in <head>, its inline script by hash). ARENA_BUNDLE_OUT writes into another directory (the release build's
// freshness check and bundle-fresh.test.js), as bundle-verify.js.
import { bundlePage } from './bundle-page.js';

bundlePage({
  name: 'bundle-wallet',
  entry: 'src/wallet-page.js',
  template: 'src/wallet-page.html',
  mark: '<script>/*@WALLET_PAGE_SCRIPT@*/</script>',
  out: 'wallet.html',
});
