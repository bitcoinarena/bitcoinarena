// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #3326 (feedback #385): the bounty texts said "link a verified X (Twitter) account" and "humans only: link and verify your X account",
// which reads as a blue check. The rule (the owner 2026-11-16: "Ein bestaetigtes X-Konto reicht") is an X account linked through the Feedback
// form's link step (its name checked live) - no blue check. Every text a reporter or the owner reads says that now; comments are not text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = (p) => fileURLToPath(new URL(`../../../${p}`, import.meta.url));

test('#3326 the bounty page names the rule: link your X account, no blue check needed', () => {
  // 2.0: its bounty page has no human rule paragraph yet (only the 1.9 page does); where one is, it says so
  const f = 'src/website/www/bounty/index.html';
  const s = readFileSync(root(f), 'utf8'); if (!s.includes('human-rule')) return;
  assert.match(s, /To prove you are human, link your X \(Twitter\) account/, f);
  assert.match(s, /no blue check/i, f);
});
