// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Orange Pill Run's first manifest body (kanban #3989, step 4 of #3926; spec §25A.8, the day round of ruling 12010), as the dev client
// signs it - once, with #3970 (tools/manifest-v40.mjs). Its developer is the release key set, 2 of 3 (kanban #3989, ruling 12109); a first
// version, it needs no handover:
//     node tools/manifest-v40/sign-part.mjs orange-pill-run <key>   then   node tools/manifest-v40/combine-sigs.mjs orange-pill-run
import { oprBody } from '../manifest-v40.mjs';

export const BODY = oprBody();
