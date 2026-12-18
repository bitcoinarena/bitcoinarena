// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE WALLET FRAME'S TEST PAGE (kanban #5094): tools/wallet-page-test-entry.js (the page plus a test page's own wallet/committee) bundled like
// wallet.html, written as wallet-test.html into $ARENA_BUNDLE_OUT only - never next to the shipped pages.
import { bundlePage } from './bundle-page.js';

if (!process.env.ARENA_BUNDLE_OUT) { console.error('bundle-wallet-test: set ARENA_BUNDLE_OUT (the test page is never written next to the shipped pages)'); process.exit(1); }
bundlePage({
  name: 'bundle-wallet-test',
  entry: 'tools/wallet-page-test-entry.js',
  template: 'src/wallet-page.html',
  mark: '<script>/*@WALLET_PAGE_SCRIPT@*/</script>',
  out: 'wallet-test.html',
});
