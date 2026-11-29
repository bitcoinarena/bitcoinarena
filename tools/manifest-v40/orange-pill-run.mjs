// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Orange Pill Run's first manifest body (kanban #3989, step 4 of #3926; spec §25A.8, the day round of ruling 12010), as the dev client
// signs it - once, with #3970 (tools/manifest-v40.mjs). It carries no developer key: the signer's is put in.
//     node packages/arena-donor/bin/arena-donor.mjs sign <dev key dir> tools/manifest-v40/orange-pill-run.mjs
import { oprBody } from '../manifest-v40.mjs';

export const BODY = oprBody();
