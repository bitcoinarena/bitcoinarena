// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// The fixtures of test-tmp-hang-guard-5132.test.mjs write what they started (pids, ports, os.tmpdir()) into HANG_FIXTURE_OUT, so the test
// can check that nothing of theirs is left once the wrapper ends.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
export const record = (name, what) => process.env.HANG_FIXTURE_OUT && writeFileSync(join(process.env.HANG_FIXTURE_OUT, name + '.json'), JSON.stringify(what));
