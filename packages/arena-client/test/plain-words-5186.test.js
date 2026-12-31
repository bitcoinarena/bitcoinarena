// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5186 (owner playtest 2026-12-16: the login page showed "opening the share at <a node's host>" - "versteht keiner"): the steps and
// errors of a sign-in and of a new wallet are plain words; servers, shares and hosts go to the console only. The page's retry rules go by
// the error's code, not its words. (The functional run of the words: arena-node/test/sync-wallet-3995.test.js "#5186".)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const VP = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8');
const SW = readFileSync(new URL('../src/sync-wallet.js', import.meta.url), 'utf8');
const JARGON = /\bshares?\b|sync server|\brev\b|re-shar|threshold|census|placeholder|evaluat|SYNC_|\$\{[^}]*host[^}]*\}/i;
const firstArg = (call) => { const m = /^(?:st\.step|step|onStep)\(\s*(`[^`]*`|'[^']*'|[a-zA-Z]+\s*\?\s*'[^']*'\s*:\s*'[^']*')/.exec(call); return m ? m[1] : null; };

test('#5186 every step text of the sign-in and the new wallet, and every error a player reads, is plain words', () => {
  const si = VP.slice(VP.indexOf("$('signin').onclick"), VP.indexOf('const showWords'));
  const calls = [...si.matchAll(/\b(?:st\.step|step)\([^\n]*/g), ...SW.matchAll(/\bonStep\((?!\))[^\n]*/g)].map((m) => m[0]).filter((c) => !/^(?:st\.step|step|onStep)\((x|t|s)\b/.test(c) && !/= \(x/.test(c));
  const texts = calls.map(firstArg).filter(Boolean);
  assert.ok(texts.length >= 10, `the step texts found (${texts.length})`);
  for (const t of texts) assert.ok(!JARGON.test(t), `plain words: ${t}`);
  const errs = [...SW.matchAll(/plainError\(\s*(`[^`]*`|'[^']*')/g)].map((m) => m[1]);
  assert.ok(errs.length >= 12, `the plain errors found (${errs.length})`);
  for (const t of errs) assert.ok(!JARGON.test(t), `plain words: ${t}`);
  // the words of the form (kanban #4531: "Username", "Password"; "Restore with your 12 or 24 words")
  for (const t of [...texts, ...errs]) assert.ok(!/sign-in name|\bPIN\b|the 24 words|recovery words/.test(t), `the form's words: ${t}`);
  assert.ok(!/new Error\('(?:wrong sign-in|no wallet under|fewer sync servers|this sign-in name is taken)/.test(SW), 'no old wording thrown');
  assert.match(si, /Signing in took too long/);
  assert.ok(!/sync server/.test([...si.matchAll(/how = [^\n]*/g)].join('\n')), 'the signed-in line says no sync servers');
});

test('#5186 the sign-in retries by the error code, not its words; the detail is logged', () => {
  const si = VP.slice(VP.indexOf("$('signin').onclick"), VP.indexOf("$('create').onclick"));
  assert.match(si, /again = code === W\.SIGNIN_CODE\.TOO_FEW \|\| code === W\.SIGNIN_CODE\.SILENT/);
  assert.match(si, /if \(fromKept && \(again \|\| code === W\.SIGNIN_CODE\.NO_WALLET \|\| code === W\.SIGNIN_CODE\.UNREAD\)\) \{ W\.forgetAccountServers\(\{ name, store \}\); if \(!e\.unheard\) continue; \}/);
  assert.ok(!/fewer sync servers than the threshold\|/.test(si), 'no match on the old words');
  assert.match(VP, /const step = \(x, detail\) => \{ if \(detail\) console\.log\(`\[arena\] #5186 \$\{detail\}`\);/);
});

test('#5186 the texts a player reads name a node by its short name, not its host', () => {
  assert.match(VP, /const nodeName = \(e\) => hostName\(e\)\.split\('\.'\)\[0\];/);
  for (const re of [/progress\([^\n]*\$\{hostName\(/, /stateOk\([^\n]*\$\{hostName\(/, /stateBad\([^\n]*\$\{hostName\(/, /homeFailed\([^\n]*\$\{hostName\(/]) assert.ok(!re.test(VP), String(re));
});

// kanban #6131: the page's two paths around the code 'records-unread' - the password sign-in hands the kept mark to the wallet code, and a
// sign-in by words with a name typed keeps the mark, forgets the kept servers and unlocks the own records
test('#6131 the page: the password sign-in knows the mark, the words unlock the records of the typed name and keep it once a server took that', async () => {
  const si = VP.slice(VP.indexOf("$('signin').onclick"), VP.indexOf("$('create').onclick"));
  assert.match(si, /W\.signInPortableWallet\(\{ name, pin, servers: set, ms: SIGNIN_PROBE_MS, mark: W\.keptWalletMark\(\{ name, store \}\)/);
  const a = VP.indexOf("$('words-go').onclick"), src = VP.slice(a, VP.indexOf('\n  };', a) + 4);
  assert.ok(a > 0);
  const run = async (name, taken = true) => {
    const calls = [], els = { 'words-in': { value: 'twelve words' }, name: { value: name }, pin: { value: '' } };
    const W = { signInNameRefusal: (n) => (n.length >= 3 ? null : 'no'), keepWalletMark: (o) => calls.push(['mark', o.name, o.seed]),
      forgetAccountServers: (o) => calls.push(['forget', o.name]), walletMarkOf: (seed) => `${seed}-mark`,
      unlockPortableWallet: async (o) => { calls.push(['unlock', o.name, o.seed, o.servers, o.every]); if (taken) o.onOwner(); return [{ ok: taken }]; } };
    new Function('$', 'refusal', 'seedFromPhrase', 'say', 'typedNwc', 'stateBad', 'signed', 'W', 'store', 'servers', 'let nwc = null;\n' + src)(
      (id) => (els[id] ||= {}), null, () => ({ ok: true, seed: 'S' }), () => {}, () => ({}), () => {}, (s) => calls.push(['signed', s]), W, { del: (k) => calls.push(['del', k]) }, async () => 'SET');
    els['words-go'].onclick();
    await new Promise((res) => setImmediate(res));
    return calls;
  };
  assert.deepEqual(await run(' Kai '), [['del', 'arena.sync.unread.S-mark'], ['signed', 'S'], ['unlock', 'kai', 'S', 'SET', true], ['mark', 'kai', 'S'], ['forget', 'kai']]);
  assert.deepEqual(await run('kai', false), [['del', 'arena.sync.unread.S-mark'], ['signed', 'S'], ['unlock', 'kai', 'S', 'SET', true]], 'no record of this wallet under the name: no mark');
  assert.deepEqual(await run(''), [['del', 'arena.sync.unread.S-mark'], ['signed', 'S']]);
});
