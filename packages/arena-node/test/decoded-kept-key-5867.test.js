// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5867 (heap snapshot of a 42c seat on a store copy: settlement.js DECODED_KEPT held 66.8 MB, 16,384 entries of ~4 KB): the
// kept decodes were keyed by the whole contract in base64 (~1.4 KB a key for a 1 KB contract). Keyed by its SHA-256, a kept decode
// costs little more than the decode itself, and the same bytes still give the same decode.
import { test } from "node:test";
import assert from "node:assert/strict";
import v8 from "node:v8";
import { runInNewContext } from "node:vm";
import { decodedContract } from "../src/settlement.js";
import { encodeRoundContract, decodeRoundContract } from "../../arena-protocol/src/contracts.js";
import { contractFor } from "./window-fixture.js";

v8.setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc");
const nodes = Array.from({ length: 7 }, (_, i) => new Uint8Array(32).fill(i + 1));

test("a kept decode costs at most 300 bytes beside the decode itself; the same bytes give the same decode", () => {
  const N = 3000;
  const cs = Array.from({ length: N }, (_, i) => encodeRoundContract({ ...contractFor(nodes), startTimeMs: BigInt(5000 + i), entryCloseMs: 900n }));
  const held = () => { const m = process.memoryUsage(); return m.heapUsed + m.arrayBuffers; };
  gc(); gc(); let b = held();
  const fresh = cs.map((c) => decodeRoundContract(new Uint8Array(c)));
  gc(); gc(); const perDecode = (held() - b) / N;
  b = held();
  for (const c of cs) decodedContract(c);
  gc(); gc(); const perKept = (held() - b) / N;
  assert.ok(fresh.length === N);
  assert.equal(decodedContract(Buffer.from(cs[7])), decodedContract(new Uint8Array(cs[7])), "the same bytes give the kept decode");
  assert.deepEqual(decodedContract(cs[9]), fresh[9]);
  assert.ok(perKept - perDecode <= 300, `a kept decode holds ${perKept.toFixed(0)} bytes, a decode ${perDecode.toFixed(0)}`);
});
