// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 r1120-refute-5-s4 (edge of #3127 "one name, one kind, on every file system"): treeFilesOf folds a FILE's path to lower case
// and checks it against files and directories, but never a DIRECTORY against another directory. lib/a.js and LIB/b.js pass every check
// and the trial (an in-memory Map); on a case-insensitive disk (macOS APFS default, Windows NTFS) installPackage writes both into one
// directory, coreTree then reads lib/a.js + lib/b.js, the tree hash no longer matches and the verified, installed game does not load
// (registrationFromPackage: "changed on disk") - so the same signed version is hosted by Linux seats and refused by Mac/Windows seats.
import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyPackage } from '../src/plugin-package.js';
import { verifyEd25519 } from '../src/ed25519.js';
import { treePackage } from './wf1489-r1120-refute-5-s3-common.js';
import { askedAgain } from './asked-again.js';

const ADAPTER = "import { A } from './lib/a.js';\nimport { B } from './LIB/b.js';\n"
  + "export const DECIDE = { name: 'case', decide(moves) { const out = {}; for (const x of moves) out[x.key] = A + B === 3 ? 'DRAW' : 'DRAW'; return out; } };\n";

test('#1489 r1120-refute-5-s4-2: a tree naming lib/ and LIB/ is refused, as it would not load from a case-insensitive disk', async () => {
  const { pkg, gameId } = treePackage('tree-dir-case', [['adapter.js', ADAPTER], ['lib/a.js', 'export const A = 1;\n'], ['LIB/b.js', 'export const B = 2;\n']]);
  const r = await askedAgain(() => verifyPackage(pkg, { verify: verifyEd25519, want: gameId }));
  assert.equal(r.ok, false, 'lib/ and LIB/ are one directory on a case-insensitive disk: the check must refuse them as it refuses X.js + x.js');
  assert.match(r.why, /are one directory on a case-insensitive disk/);
});
