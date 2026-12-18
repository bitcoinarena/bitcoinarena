// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// TEST-ONLY ENTRY of the wallet frame's page (kanban #5094): the page plus a test page's own wallet and committee, taken from the globals
// ARENA_FRAME_WALLET / ARENA_FRAME_COMMITTEE. Kept out of src/ and never bundled into the shipped wallet.html (tools/bundle-wallet.js bundles src/wallet-page.js);
// tools/bundle-wallet-test.js writes it as wallet-test.html into $ARENA_BUNDLE_OUT only.
import { useFrameHooks } from '../src/wallet-page.js';

useFrameHooks({ openWallet: globalThis.ARENA_FRAME_WALLET, committeeOf: globalThis.ARENA_FRAME_COMMITTEE });
