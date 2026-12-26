// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3246: the client builds to one self-contained page that loads no script from elsewhere.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

test("client/build.mjs writes one html with the whole game inlined", () => {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "opr-build-")), "index.html");
  execFileSync(process.execPath, [new URL("../client/build.mjs", import.meta.url).pathname, "--out", out], { encoding: "utf8" });
  const html = fs.readFileSync(out, "utf8");
  assert.doesNotMatch(html, /<script[^>]+src=/);
  assert.doesNotMatch(html, /^\s*(import|export)\s/m);
  for (const s of ["function stepWorld", "function buildLevel", "function drawWorld", "window.OPR_DAY", "user-select: none", "touch-action"]) assert.ok(html.includes(s), s);
  for (const s of ["Lightning address", "function saveLn", "/lnaddress", "2,500", "real sats", "bounty", "prize", "@bitcoinarena_io"]) assert.ok(!html.toLowerCase().includes(s.toLowerCase()), s);   // kanban #3927: no prize any more
  const js = html.match(/<script>\n([\s\S]*)<\/script>/)[1];
  assert.doesNotThrow(() => new Function(js));
});
