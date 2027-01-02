// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE NATIVE SIGNATURE CHECKS A TEST'S MESSAGES COST, COUNTED (kanban #7568): the work that holds a seat's thread, whatever the machine's speed.
import crypto from 'node:crypto';
import { createRequire, syncBuiltinESMExports } from 'node:module';

const watched = new Set();
let checks = 0;
const count = (message) => { if (watched.has(Buffer.from(message).toString('hex'))) checks++; };
const verify = crypto.verify;
crypto.verify = (algorithm, data, ...rest) => { count(data); return verify(algorithm, data, ...rest); };
syncBuiltinESMExports();
// and the Schnorr checks: src/schnorr.js asks this module by its name at each call
const secp = createRequire(import.meta.url)('tiny-secp256k1'), { verifySchnorr } = secp;
secp.verifySchnorr = (message, ...rest) => { count(message); return verifySchnorr(message, ...rest); };

/** Count from now on the checks of these messages (hex), from 0. */
export const watchChecks = (messages) => { for (const m of messages) watched.add(m); checks = 0; };
export const checksMade = () => checks;
