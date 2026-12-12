// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE FAUCET'S BOOK IN SQLITE (kanban #4451, ruling #4442 item 5, follow-up of #4163): the book was one JSON file, parsed and written whole on every
// grant, top-up and refill - a write per row of a file of every row. Here each row of each list of the book (players, unsure, refills, paid,
// playerDays, welcomed, ...) is a row of its own (book_rows, by list), and every other field a value (book_meta). read() answers the book as the
// file held it; save(book) writes in one transaction only what changed since that book was read (a row gone is deleted, a new or changed one
// inserted), so a grant writes its one row. The fold's archive is a table (book_archive), written in the same transaction as the folded book.
// A store with nothing in it takes the JSON book once (`importFrom`), and the file is moved aside (<book>.migrated-<ms>), never removed.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, renameSync, existsSync } from 'node:fs';

export function openFaucetBookStore(path = ':memory:', { importFrom = null } = {}) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS book_rows (id INTEGER PRIMARY KEY AUTOINCREMENT, list TEXT NOT NULL, json TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS book_rows_by_list ON book_rows (list, id);
    CREATE TABLE IF NOT EXISTS book_meta (key TEXT PRIMARY KEY, json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS book_archive (id INTEGER PRIMARY KEY AUTOINCREMENT, day TEXT NOT NULL, json TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS book_archive_by_day ON book_archive (day);`);
  const seen = new WeakMap();   // a book read here -> its rows as read: list -> [{ id, json }]
  const q = {
    rows: db.prepare('SELECT id, list, json FROM book_rows ORDER BY id'),
    meta: db.prepare('SELECT key, json FROM book_meta'),
    add: db.prepare('INSERT INTO book_rows (list, json) VALUES (?, ?)'),
    drop: db.prepare('DELETE FROM book_rows WHERE id = ?'),
    dropList: db.prepare('DELETE FROM book_rows WHERE list = ?'),
    setMeta: db.prepare('INSERT INTO book_meta (key, json) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET json = excluded.json'),
    dropMeta: db.prepare('DELETE FROM book_meta WHERE key = ?'),
    archive: db.prepare('INSERT INTO book_archive (day, json) VALUES (?, ?)'),
    count: db.prepare('SELECT (SELECT COUNT(*) FROM book_rows) + (SELECT COUNT(*) FROM book_meta) AS n'),
    archived: db.prepare('SELECT json FROM book_archive WHERE day = ? ORDER BY id'),
    list: db.prepare('SELECT json FROM book_rows WHERE list = ? ORDER BY id'),
  };
  const tx = (fn) => { db.exec('BEGIN IMMEDIATE'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { try { db.exec('ROLLBACK'); } catch { /* none open */ } throw e; } };
  const read = () => {
    const book = {}, rows = new Map();
    for (const { key, json } of q.meta.all()) book[key] = JSON.parse(json);
    for (const { id, list, json } of q.rows.all()) {
      if (!Array.isArray(book[list])) book[list] = [];
      book[list].push(JSON.parse(json));
      if (!rows.has(list)) rows.set(list, []);
      rows.get(list).push({ id: Number(id), json });
    }
    if (!book.paid) book.paid = [];
    seen.set(book, rows);
    return book;
  };
  const writeDiff = (book) => {
    const had = seen.get(book);
    const lists = new Set([...Object.keys(book).filter((k) => Array.isArray(book[k])), ...(had ? had.keys() : [])]);
    for (const list of lists) {
      const now = Array.isArray(book[list]) ? book[list].map((r) => JSON.stringify(r)) : [];
      if (!had) { q.dropList.run(list); for (const j of now) q.add.run(list, j); continue; }
      const left = new Map();   // json -> how many of the new list are still to be found among the rows read
      for (const j of now) left.set(j, (left.get(j) || 0) + 1);
      for (const r of had.get(list) || []) { const n = left.get(r.json) || 0; if (n > 0) left.set(r.json, n - 1); else q.drop.run(r.id); }
      for (const j of now) { const n = left.get(j) || 0; if (n > 0) { q.add.run(list, j); left.set(j, n - 1); } }
    }
    for (const [k, v] of Object.entries(book)) if (!Array.isArray(v)) { if (v === undefined) q.dropMeta.run(k); else q.setMeta.run(k, JSON.stringify(v)); }
    if (had) for (const k of lists) if (!(k in book)) q.dropMeta.run(k);
    seen.delete(book);   // written: a second save of the same object is a whole write of its lists
  };
  const save = (book, { archive = null } = {}) => tx(() => {
    if (archive) for (const [day, rows] of archive) for (const r of rows) q.archive.run(String(day), JSON.stringify(r));
    writeDiff(book);
  });
  if (importFrom && q.count.get().n === 0 && existsSync(importFrom)) {
    const book = JSON.parse(readFileSync(importFrom, 'utf8'));
    tx(() => writeDiff(book));
    renameSync(importFrom, `${importFrom}.migrated-${Date.now()}`);
  }
  // ONE LIST, NOT THE WHOLE BOOK (kanban #4643): the node faucet's public door needs only `paid`; read() parsed every players' row for it.
  // A list read here is for looking only (it is not a book save() can diff against)
  const readList = (name) => q.list.all(String(name)).map((r) => JSON.parse(r.json));
  return { read, readList, save, archived: (day) => q.archived.all(String(day)).map((r) => JSON.parse(r.json)), close: () => db.close(), db };
}
