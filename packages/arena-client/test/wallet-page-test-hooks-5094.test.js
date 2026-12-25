// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5094: the seed-holding wallet frame's page must not take its wallet or its committee check from a page global
// (ARENA_FRAME_WALLET / ARENA_FRAME_COMMITTEE) - anything that runs on the page first could hand it a fake wallet or a fake committee.
// The test hooks come only through useFrameHooks, called by a test-only entry kept out of src/ and out of the shipped wallet.html.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const GLOBALS = /ARENA_FRAME_WALLET|ARENA_FRAME_COMMITTEE/;

test('wallet-page.js reads no ARENA_FRAME_* page global', () => {
  const code = read('../src/wallet-page.js').replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(code, GLOBALS);
  assert.doesNotMatch(code, /(window|globalThis|self)\s*\.\s*ARENA_FRAME_/);
  assert.match(code, /export function useFrameHooks\(/);
});

test('the shipped wallet.html carries no ARENA_FRAME_* global and no test entry', () => {
  const page = read('../../../src/arena-ui/wallet.html');
  assert.doesNotMatch(page, GLOBALS);
  assert.doesNotMatch(read('../tools/bundle-wallet.js'), /wallet-page-test-entry/);
});

test('only the test-only entry, outside src/, passes the test page globals in', () => {
  const entry = new URL('../tools/wallet-page-test-entry.js', import.meta.url);
  assert.ok(existsSync(entry));
  const text = readFileSync(entry, 'utf8');
  assert.match(text, /from '\.\.\/src\/wallet-page\.js'/);
  assert.match(text, /useFrameHooks\(\{ openWallet: globalThis\.ARENA_FRAME_WALLET, committeeOf: globalThis\.ARENA_FRAME_COMMITTEE \}\)/);
  // the test page is written into $ARENA_BUNDLE_OUT only, never next to the shipped pages
  assert.match(read('../tools/bundle-wallet-test.js'), /if \(!process\.env\.ARENA_BUNDLE_OUT\)[^\n]*process\.exit\(1\)/);
});
