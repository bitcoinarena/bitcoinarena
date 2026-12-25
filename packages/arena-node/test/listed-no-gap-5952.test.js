// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5952: a family's listing has no gap - the RPS case of 2026-12-19 (v14..v20, v14/v15 still in use, newest four v17..v20)
import test from 'node:test';
import assert from 'node:assert/strict';
import { fillListedGaps } from '../src/listed-no-gap.js';

const fam = ['v20', 'v19', 'v18', 'v17', 'v16', 'v15', 'v14'];   // newest first

test('#5952 the handover version between the newest four and an older one in use is listed', () => {
  const listed = new Set(['v20', 'v19', 'v18', 'v17', 'v15', 'v14']);
  fillListedGaps([fam], listed);
  assert.deepEqual([...fam].filter((v) => !listed.has(v)), [], 'v16 must be listed');
});

test('#5952 idle versions older than the oldest listed one stay out', () => {
  const listed = new Set(['v20', 'v19', 'v18', 'v17']);
  fillListedGaps([fam], listed);
  assert.deepEqual([...listed].sort(), ['v17', 'v18', 'v19', 'v20']);
});

test('#5952 families are filled each on its own', () => {
  const other = ['b3', 'b2', 'b1'];
  const listed = new Set(['v20', 'v15', 'b3']);
  fillListedGaps([fam, other], listed);
  assert.equal(listed.has('v16'), true);
  assert.equal(listed.has('v14'), false);
  assert.equal(listed.has('b2'), false);
});
