// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE NATIVE SIGNATURE CHECKS A TEST'S MESSAGES COST, COUNTED (kanban #7568): the work that holds a seat's thread, whatever the machine's speed.
import crypto from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';

const watched = new Set();
let checks = 0;
const verify = crypto.verify;
crypto.verify = (algorithm, data, ...rest) => { if (watched.has(Buffer.from(data).toString('hex'))) checks++; return verify(algorithm, data, ...rest); };
syncBuiltinESMExports();

/** Count from now on the checks of these messages (hex), from 0. */
export const watchChecks = (messages) => { for (const m of messages) watched.add(m); checks = 0; };
export const checksMade = () => checks;
