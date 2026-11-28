// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// The btc-updown-15m 2.0 version's body (kanban #3966, ruling in card comment 12016), as the dev client signs it - once, with #3970 (tools/manifest-v40.mjs):
//     node packages/arena-donor/bin/arena-donor.mjs sign <dev key dir> tools/manifest-v40/btc-updown-15m.mjs
import { bodyOf } from '../manifest-v40.mjs';

export const BODY = await bodyOf('btc-updown-15m');
