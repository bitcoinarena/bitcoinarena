// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 r1120-refute-5-s3: a tree may name a file and a directory alike (x.js and x.js/y.js, both pass treePathRefusal). The
// checks and the trial (an in-memory Map) take it; installPackage then throws EEXIST/EISDIR out of server.js adoptPackage, which does not
// catch it - takeGame throws, autoUpdate records no verdict (no `checked`, no trial refusal) and fetches, checks and trials the same
// developer-signed version again from every source on every sweep, leaving a half-written plugins/<id>/ behind (refused at each start).
import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyPackage, installPackage } from '../src/plugin-package.js';
import { verifyEd25519 } from '../src/ed25519.js';
import { treePackage, DRAW } from './wf1489-r1120-refute-5-s3-common.js';
import { askedAgain } from './asked-again.js';

test('#1489 r1120-refute-5-s3-2: a tree naming a file and a directory alike is refused by the check, never thrown out of installPackage', async () => {
  const { pkg, gameId } = treePackage('tree-file-dir', [['adapter.js', DRAW], ['x.js', 'export const a = 1;\n'], ['x.js/y.js', 'export const b = 2;\n']]);
  const r = await askedAgain(() => verifyPackage(pkg, { verify: verifyEd25519, want: gameId }));
  assert.equal(r.ok, false, 'verifyPackage passed a tree installPackage cannot write: adoptPackage throws instead of refusing');
  assert.match(r.why, /x\.js is a file and a directory of x\.js\/y\.js/);
});
