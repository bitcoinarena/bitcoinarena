// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5170: a stand-in venue for the reader thread's test - the last trade is always now, at a fixed price.
export async function readPrice() { return { cents: 8297193, atMs: Date.now() }; }
