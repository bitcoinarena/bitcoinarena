// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PAGE'S HALF OF THE HANDOFF (kanban #3978, #3925 step 4, spec §25B.4): a round of protocol 40 is entered in the page and never run in it -
// the join ends 'hosted' before Unity is told 'joined', a client in the page's frame is never handed such a round, and the bundle the page
// loads carries the handoff. Read from the page's text, as the other page tests do; the browser run is on the card.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const TEXT = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const BUNDLE = readFileSync(new URL('../../../src/arena-ui/arena-client.js', import.meta.url), 'utf8');

test('#3978 the page bundle carries the handoff, and the page served is the bundle built', () => {
  for (const n of ['handoffMake', 'handoffPickHoster', 'handoffPlayUrl', 'handoffNotice', 'handoffSignedResult', 'confirmCheck'])
    assert.match(BUNDLE, new RegExp(`${n}: ${n}`), n);
  assert.equal(BUNDLE, readFileSync(new URL('../dist/arena-client.js', import.meta.url), 'utf8'));
});

test('#3978 a joined protocol-40 round ends "hosted" and goes to its node, before the late-entry hold and Unity\'s "joined"', () => {
  const hook = TEXT.indexOf("if (window.ARENA_ENTRY && ARENACLIENT.handoffHostedRound && ARENACLIENT.handoffHostedRound(window.ARENA_ROUND)) {");
  const late = TEXT.indexOf('// A LATE ENTRY IS HELD TO ITS JOIN TICK');
  assert.ok(hook > 0 && late > hook, 'the hosted branch comes before any branch that sets joined');
  const branch = TEXT.slice(hook, late);
  assert.match(branch, /join\.state = 'hosted'/);
  assert.match(branch, /window\.ARENA_HOSTED_GO\(id\)/);
  assert.match(branch, /return;\n\s*}\s*$/);
  assert.doesNotMatch(branch, /state = 'joined'/);
});

test('#3978 a client in the page\'s frame is never handed or entered into a hosted round', () => {
  assert.match(TEXT, /rows: \(\) => moneyFirst\(\(window\.ARENA_LOBBY \|\| \[\]\)\.filter\(\(r\) => !rowHosted\(r\)\)\)/);
  assert.match(TEXT, /allRows: \(\) => \(holdForReveal\(\) \? \[\] : fullRounds\(sameVersionPerSlot\(moneyFirst\(\(window\.ARENA_LOBBY_ROWS \|\| \[\]\)\.filter\(\(r\) => !rowHosted\(r\)\), true\)/);
  assert.match(TEXT, /join: \(id\) => \{ if \(rowHosted\(/);
  // rowHosted reads the contract's protocol by the bundle's rule
  const def = TEXT.slice(TEXT.indexOf('const rowHosted = '), TEXT.indexOf('const rowHosted = ') + 300);
  assert.match(def, /ARENACLIENT\.handoffHostedRound\(c\)/);
});

test('#3978 the handoff hands the session key only; the entry and its locks go to the seats from the page', () => {
  const go = TEXT.slice(TEXT.indexOf('window.ARENA_HOSTED_GO = async'), TEXT.indexOf('window.ARENA_EXCHANGE_INTO = async'));
  assert.ok(go.length > 200);
  assert.match(go, /await client\.join\(entry\)/);
  assert.ok(go.indexOf('await client.join(entry)') < go.indexOf('window.ARENA_HANDOFF('), 'entered before the navigation');
  const call = go.slice(go.indexOf('window.ARENA_HANDOFF('));
  for (const bad of ['seed', 'ARENA_STAKE_LOCK', 'stakeLock', 'mnemonic', 'identity.secret']) assert.ok(!call.includes(bad), bad);
  // the notice and the way back are drawn by the page's own script, and navigate with a real navigation
  const hosted = TEXT.slice(TEXT.indexOf('<script id="arena-hosted-script">'), TEXT.indexOf('</script>', TEXT.indexOf('<script id="arena-hosted-script">')));
  assert.match(hosted, /location\.assign\(url\)/);
  // kanban #5121 (owner ruling #5128 2026-12-15 "Spiel wird in die Lobby eingebettet", §25B.4 changed): the play page in a frame of this tab - the
  // hoster's own address in it, never a document the page writes
  assert.match(hosted, /createElement\('iframe'\)/);
  assert.doesNotMatch(hosted, /srcdoc|createObjectURL/);
  assert.match(hosted, /C\.handoffReturned\(location\.search\)/);
  assert.match(hosted, /C\.confirmRoundOf\(location\.search\)/);
});
