// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Next Block with the one core its test rounds name (TRUCK_CORE_HASH). A node checks every installed core in a sandbox at its start,
// so a test that starts many nodes pays for cores no round of it runs (kanban #7728). With one core there is
// no wrong one to pick: a replaying file keeps one daemon on HOSTED, as verify.test.js does.
import { NEXTBLOCK, TRUCK_CORE_HASH } from '../../../nextblock/plugin/nextblock.js';
import { toHex } from '../../../arena-protocol/src/hash.js';

const named = toHex(TRUCK_CORE_HASH);
export const ONE_CORE = [{ ...NEXTBLOCK, cores: new Map([[named, NEXTBLOCK.cores.get(named)]]) }];
