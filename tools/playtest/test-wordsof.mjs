// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import test from "node:test"; import assert from "node:assert/strict";
import { wordsOf } from "./lib.mjs";
test("#5993 kept words carry no list number", () => {
  assert.deepEqual(wordsOf(["1marble", " 2 staff ", "12. zoo", "", "abandon"]), ["marble", "staff", "zoo", "abandon"]);
});
