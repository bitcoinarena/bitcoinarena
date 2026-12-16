// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE VERIFY PAGE, WRITTEN (kanban #3999, #3930 step 7, spec §24C.3; shared helper kanban #5098): src/verify-page.js bundled by esbuild into one iife, put inline into
// src/verify-page.html in place of its one script's marker, written to src/arena-ui/verify.html - one self-contained file that loads nothing
// (its script and style go by hash under the bundle's strict policy). ARENA_BUNDLE_OUT writes into another directory, so the release
// build (tools/release/page-bundle.mjs freshness) and bundle-fresh.test.js can rebuild it and compare with what is committed.
import { bundlePage } from './bundle-page.js';

bundlePage({
  name: 'bundle-verify',
  entry: 'src/verify-page.js',
  template: 'src/verify-page.html',
  mark: '<script>/*@VERIFY_PAGE_SCRIPT@*/</script>',
  out: 'verify.html',
});
