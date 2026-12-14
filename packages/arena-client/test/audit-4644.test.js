// kanban #4644 (wf1489 a20 d1-pat-client-1): the login page's no-frame redirect (verify-page.js goNodeSite) once checked the guard and its
// registrar only at the node's /app/<bundle>/ and then used the node's /site/verify-sw.html, whose bytes it never read, trusting its
// 'arena-sw-ready'. Kanban #4708 held both copies to the signed list - but the browser fetches the registrar again at the move and the guard
// at register(), bytes no other origin can read. Since kanban #4893 there is no redirect: the seed never goes to a node's origin, and no
// message from a node page is taken as proof of anything. This test keeps it so.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const SRC = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8');

test('#4644/#4893: the login page has no move to a node\'s /site/ and takes no "arena-sw-ready" as proof', () => {
  assert.ok(!SRC.includes('const goNodeSite = async () => {'), 'goNodeSite is gone');
  assert.doesNotMatch(SRC, /location\.(assign|replace)\(`\$\{base\}\/site\/verify-sw\.html#arena-handover=/);
  assert.doesNotMatch(SRC, /arena-sw-ready/);
});
