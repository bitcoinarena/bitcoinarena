// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// node tools/entries-past-outpoint-bound.mjs <seat store>: the stored entries the outpoint rule no longer takes (kanban #5935, ruling 17204
// point 4) - a free entry naming a donation outpoint, or any entry naming more than 2 x DONATION_SET_MAX_RECIPIENTS - listed before the roll.
// The store is opened immutable, so SQLite takes no lock and makes no -wal or -shm file: nothing in the store's directory is created or
// changed. An immutable open does not read a write-ahead log, so a store with one is refused: stop the seat first (a clean stop folds the
// log into the store), or list a copy. One JSON line per row, then the count; exits 1 when there is one.
import { DatabaseSync } from 'node:sqlite';
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { entryOutpointsRefusal } from '../../arena-protocol/src/contracts.js';

const path = process.argv[2];
if (!path) { console.error('node tools/entries-past-outpoint-bound.mjs <seat store>'); process.exit(2); }
if (statSync(`${path}-wal`, { throwIfNoEntry: false })?.size) { console.error(`${path}-wal holds writes not yet in the store: stop the seat first, or list a copy`); process.exit(2); }
const db = new DatabaseSync(`${pathToFileURL(resolve(path)).href}?immutable=1`, { readOnly: true });
let rows = 0, past = 0;
for (const r of db.prepare('SELECT entry_id, round_id, contract, joined_ms FROM entries').iterate()) {
  rows++;
  const why = entryOutpointsRefusal(new Uint8Array(r.contract));
  if (!why) continue;
  past++;
  console.log(JSON.stringify({ entry: Buffer.from(r.entry_id).toString('hex'), round: Buffer.from(r.round_id).toString('hex'), bytes: r.contract.length, joinedMs: Number(r.joined_ms), why }));
}
db.close();
console.log(`${past} of ${rows} stored entries are past the outpoint bound`);
process.exit(past ? 1 : 0);
