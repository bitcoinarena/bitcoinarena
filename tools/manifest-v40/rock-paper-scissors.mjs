// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// The rock-paper-scissors 2.0 version's body (kanban #3966, ruling in card comment 12016), as the dev client signs it - once, with #3970 (tools/manifest-v40.mjs):
// signed by the release key set, 2 of 3, and handed over by its old developer key (kanban #3989, ruling 12109):
//     node tools/manifest-v40/sign-part.mjs rock-paper-scissors <key> [--handover]   then   node tools/manifest-v40/combine-sigs.mjs rock-paper-scissors
import { bodyOf } from '../manifest-v40.mjs';

export const BODY = await bodyOf('rock-paper-scissors');
