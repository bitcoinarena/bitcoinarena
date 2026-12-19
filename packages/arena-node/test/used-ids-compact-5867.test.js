// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5867 (heap snapshot of a 42c seat on a store copy: the prune sweep's used ids held 70 MB; live seat L3 sampled: 70 MB still
// held from readUsedRoundsSliced, idKey strings 37.8 MB): the used ids of a read cost a few bytes an id, not a string and a Set entry.
import { test } from "node:test";
import assert from "node:assert/strict";
import v8 from "node:v8";
import { runInNewContext } from "node:vm";
import { openStore } from "../src/store.js";

v8.setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc");
const id = (n) => { const b = Buffer.alloc(32); b.writeUInt32BE(n, 0); b.writeUInt32BE(n * 2654435761 >>> 0, 4); return b; };

test("the used ids of a read hold at most 24 bytes an id (heap and array buffers), and still answer every used id and no other", async () => {
  const { readUsedRoundsSliced, idKey } = await import("../src/transcript-prune.js");
  const db = openStore(":memory:");
  const N = 200000;
  const ins = db.prepare("INSERT INTO head_to_head_decisions (round_id, decision) VALUES (?, ?)");
  db.exec("BEGIN");
  for (let n = 1; n <= N; n++) ins.run(id(n), "{}");
  db.exec("COMMIT");
  gc(); gc();
  const held = () => { const m = process.memoryUsage(); return m.heapUsed + m.arrayBuffers; };
  const before = held();
  const u = await readUsedRoundsSliced(db, { yieldNow: async () => {} });
  gc(); gc();
  const perId = (held() - before) / N;
  assert.equal(u.ids.size, N);
  for (const n of [1, 2, 777, 123456, N]) assert.ok(u.ids.has(idKey(id(n))), `used id ${n} is answered`);
  for (const n of [N + 1, N + 2, 9999999]) assert.ok(!u.ids.has(idKey(id(n))), `an unused id ${n} is not`);
  assert.ok(perId <= 24, `the used ids hold ${perId.toFixed(1)} bytes an id`);
  u.ids.add(idKey(id(N + 7)));
  assert.ok(u.ids.has(idKey(id(N + 7))), "a mark folded in after the read is answered");
  assert.ok(u.ids.has(idKey("text-id")) === false && (u.ids.add(idKey("text-id")), u.ids.has(idKey("text-id"))), "a text id is kept beside the numbers");
  db.close();
});
