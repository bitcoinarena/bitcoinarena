// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Imports nothing: plugin-package.js reads it, and must load where no node_modules are (audit-hosting-a8-1-1.test.js).
// A VERDICT THAT ONLY RAN OUT OF TIME is marked where a deadline, the machine's signal or a lingering trial thread is seen, and the
// mark travels as data (kanban #7586): a core and a manifest write the text of a refusal, so no text is read for it.
export const timeError = (message, outOfTime = true) => Object.assign(new Error(message), { outOfTime });
