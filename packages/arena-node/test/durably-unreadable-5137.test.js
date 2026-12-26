// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A LEVEL durably() CANNOT READ IS NOT FULL (kanban #5137): when `PRAGMA synchronous` returns no row, the write-ahead record was written
// without the switch to FULL being checked, so it could land at NORMAL. An SQLite authorizer answering SQLITE_IGNORE reaches that gap.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync, constants } from 'node:sqlite';
import { openStore, durably } from '../src/store.js';

const FULL = 2, NORMAL = 1;
// compiled fresh each time: the authorizer is asked when a statement compiles, and openStore keeps compiled statements
const level = (db) => Number(Object.values(DatabaseSync.prototype.prepare.call(db, 'PRAGMA synchronous').get())[0]);

/** A store whose `PRAGMA synchronous` reads (and, with `writes`, its sets too) are ignored while `blind.on` holds. */
function blinded({ writes }) {
  const db = openStore(':memory:');
  const blind = { on: true };
  db.setAuthorizer((action, name, value) => (
    blind.on && action === constants.SQLITE_PRAGMA && name === 'synchronous' && (writes || value == null)
      ? constants.SQLITE_IGNORE : constants.SQLITE_OK));
  return { db, blind };
}

/** durably(fn) on that store: whether fn ran, and the level it ran at (read with the authorizer stood down). */
function attempt(db, blind) {
  let ranAt = null, error = null;
  try {
    durably(db, () => { blind.on = false; try { ranAt = level(db); } finally { blind.on = true; } });
  } catch (e) { error = e; }
  return { ranAt, error };
}

for (const writes of [true, false]) {
  test(`#5137 synchronous unreadable${writes ? ' and unsettable' : ''}: fn runs verified FULL or not at all, never at NORMAL`, () => {
    const { db, blind } = blinded({ writes });
    assert.equal(db.prepare('PRAGMA synchronous').get(), undefined, 'the authorizer hides the level');
    const { ranAt, error } = attempt(db, blind);
    if (ranAt === null) assert.match(String(error?.message), /durably: synchronous = FULL did not take effect/);
    else assert.equal(ranAt, FULL, `fn ran at ${ranAt === NORMAL ? 'NORMAL' : ranAt}`);
  });
}

test('#5137 a readable store is unchanged: fn runs at FULL and the store is NORMAL again after it', () => {
  const db = openStore(':memory:');
  let ranAt = null;
  durably(db, () => { ranAt = level(db); });
  assert.equal(ranAt, FULL);
  assert.equal(level(db), NORMAL);
});
