// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import test from "node:test"; import assert from "node:assert/strict"; import { readFileSync } from "node:fs";
import * as lib from "./lib.mjs";
// kanban #6025: play-one.mjs called judgePlayed without importing it; every lib export a step script calls must be imported
for (const f of ["play-one.mjs", "play-rps2.mjs", "play-money.mjs"]) test(`${f} imports every lib.mjs function it calls`, () => {
  const s = readFileSync(new URL(f, import.meta.url), "utf8"); const m = /import \{([^}]*)\} from .\.\/lib\.mjs./.exec(s); const got = new Set((m ? m[1] : "").split(",").map((x) => x.trim()));
  for (const name of Object.keys(lib)) if (typeof lib[name] === "function" && new RegExp(`\\b${name}\\(`).test(s.replace(m ? m[0] : "", ""))) assert.ok(got.has(name), `${f} calls ${name} but does not import it`);
});
