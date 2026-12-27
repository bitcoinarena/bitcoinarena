// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT A BROWSER GIVES THE PAGE BETWEEN WHEN THE LOGIN PAGE SENT THE PLAYER (kanban #6937), for the tests that run verify-sw.html's own script
import { createHash, webcrypto } from 'node:crypto';
import { LOGIN_ORIGINS } from '../src/wallet-frame.js';

export const LOGIN = LOGIN_ORIGINS[0];
/** The address's search: the sha256 of the fragment the login page made. */
export const searchOf = (hash) => { const m = /^#arena-handover=(.*)$/s.exec(String(hash || '')); return m ? '?h=' + createHash('sha256').update(m[1]).digest('hex') : ''; };
export const FROM_LOGIN = { referrer: `${LOGIN}/` };
export const BROWSER = { URL, TextEncoder, crypto: webcrypto, Uint8Array };
