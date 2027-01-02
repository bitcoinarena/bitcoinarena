// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE NODE LIST BY PING (kanban #4531, the owner 2026-12-13): the round trip of each node's first small request (its signed /identity) is
// measured and shown on its card ("23 ms"); the cards are sorted fastest first and the suggested node is the fastest that passed the release
// check; re-sorted as answers come in, frozen 2 s after the first card or at the player's first touch of the list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const js = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8');

test('#4531 each node\'s ping is its first request\'s round trip, kept with its facts', () => {
  assert.match(js, /if \(pingMs === null\) pingMs = Math\.max\(1, Math\.round\(performance\.now\(\) - t0\)\)/);
  assert.match(js, /return \{ endpoint: base, node, pingMs, operatorId:/);
});

test('#4531 the cards: ping shown, sorted fastest first, the fastest passed node suggested, frozen after 2 s or a touch', () => {
  assert.match(js, /el\('span', \{ cls: 'ping', text: Number\.isFinite\(n\.pingMs\) \? `\$\{n\.pingMs\} ms` : '' \}\)/);
  assert.match(js, /li\.addEventListener\('click', choose\);/, 'the whole row is the button');
  assert.match(js, /\.sort\(\(a, b\) => \(Number\(b\.li\.classList\.contains\('suggested'\)\) - Number\(a\.li\.classList\.contains\('suggested'\)\)\) \|\| \(pingOf\(a\.n\) - pingOf\(b\.n\)\)\)/);
  assert.match(js, /filter\(\(r\) => passed\(r\.n\)\)\.sort\(\(a, b\) => pingOf\(a\.n\) - pingOf\(b\.n\)\)\[0\]/);
  assert.match(js, /if \(rows\.size === 1\) setTimeout\(freeze, 2000\);/);
  assert.match(js, /for \(const ev of \['pointerdown', 'touchstart', 'focusin'\]\) \$\('nodes'\)\.addEventListener\(ev, freeze/);
  assert.match(js, /const arrange = \(\) => \{\n\s+if \(frozen\) \{ limitRows\(\); return; \}/);
  assert.ok(!/\$\('nodes'\)\.prepend\(r\.li\); statusOf\(n\); \}/.test(js), 'the first that passed is no longer put on top whatever its ping');
});

test('#4531 the suggested card says it could be the home base, with a fold that says what a home base is - as the design does it', () => {
  // compact since the owner's "Mach es kompakter": a small tag, the explainer as its title (an info sign)
  assert.match(js, /const homeTag = \(\) => el\('span', \{ cls: 'tag', title: `The fastest node for your connection - selected as your home base\. \$\{HOME_BASE_TEXT\}` \}/);
  assert.match(js, /best\.li\.insertBefore\(homeTag\(\), best\.li\.querySelector\('\.ping'\)\)/, 'only on the suggested row');
  assert.match(js, /const h = r\.li\.querySelector\('\.tag'\); if \(h\) h\.remove\(\);/, 'gone from a row no longer suggested');
  assert.match(js, /HOME_BASE_TEXT = 'Your home base is where you open the arena/);
  assert.ok(!/mastodon/i.test(js.replace(/^\s*\/\/.*$/gm, '')), 'no other service named on the page');
});

test('#4531 Sign in and Create show their steps in a centered modal: progress bar, failure in red with Close and Try again', () => {
  const html = readFileSync(new URL('../src/verify-page.html', import.meta.url), 'utf8');
  assert.match(html, /<div id="steps-modal" class="hidden" role="dialog" aria-modal="true"[\s\S]*?<ol id="create-steps" class="hidden"><\/ol>[\s\S]*?id="steps-again"[\s\S]*?id="steps-close"/);
  assert.match(html, /#steps-modal\.modal\{position:fixed;inset:0;[^}]*align-items:center;justify-content:center;padding:16px;background:rgba\(5,8,15,\.72\)\}/);
  assert.match(html, /#steps-modal \.modal-card\{width:100%;max-width:420px;/, 'fits a phone');
  assert.match(js, /openSteps\('Signing in', \(\) => \$\('signin'\)\.click\(\)\);/);
  assert.match(js, /openSteps\('Creating your wallet', \(\) => \$\('create'\)\.click\(\)\);/);
  assert.match(js, /const stateBad = \(t\) => \{ say\('signin-state', t\); \$\('signin-state'\)\.className = 'errcard'; if \(stepsOpen\(\)\) stepsFail\(t\); \};/);
});

test('#4888 a first visit asks the verified nodes for the sync servers too, not only the picked one (two must name a server)', () => {
  // kanban #4531 (sign-in speed): the nodes this visit verified first, then the kept ones; how many are asked is syncServersFrom's `most` (#7431: one address per node)
  assert.match(js, /may\.has\([^\n]*add\(node, e\); \};\s*adds\(picked\.node, picked\.endpoint\);\s*for \(const \[node, e\] of verifiedAt\) adds\(node, e\);\s*for \(const x of kept\) add\(x && x\.node, x && x\.endpoint\);/);
  assert.match(js, /const others = seatsNow\(\);/);
  assert.match(js, /W\.syncServersFrom\(\{ seats: others, localOk, census: mayHoldShares\(\),/);
});

test('#4531 compact: one slim node line, a plain check badge, no connection field at sign-in', () => {
  const html = readFileSync(new URL('../src/verify-page.html', import.meta.url), 'utf8');
  assert.match(js, /c\.release\.testBuild \? '\\u2713 Test build, files verified'/);
  assert.ok(!/version not signed\) \(verified\)/.test(js));
  const form = html.slice(html.indexOf('<div id="signin-main">'), html.indexOf('<div id="words-box"'));
  assert.ok(form.indexOf('id="signin"') > 0 && form.indexOf('id="signin"') < form.indexOf('id="remember"'), 'Sign in, then the remember box');
  assert.ok(!/nwc-|Nostr Wallet Connect/.test(form), 'kanban #8438: the sign-in step asks for no wallet connection');
  assert.match(html, /<span id="bar-test" class="hidden testb">TESTNET<\/span>/);
  assert.match(html, /<h2>Choose your home base &mdash; fastest first/);
});

test('#4531 the intro is six short icon rows with a Learn more fold; the list state is behind an info sign; a node in a roll is "updating"', () => {
  const html = readFileSync(new URL('../src/verify-page.html', import.meta.url), 'utf8');
  const gen = html.indexOf('<div id="how-general"'), at = html.indexOf('<ul class="how-rows">', gen);   // the general explainer (the trust step has its own rows)
  const rows = html.slice(at, html.indexOf('</ul>', at));
  assert.equal((rows.match(/<li><svg class="ic"/g) || []).length, 6);
  for (const w of ['Home base', 'Wallet', 'Sats', 'Backup', 'Rounds', 'Checked software']) assert.ok(rows.includes(`<b>${w}</b>`), w);
  assert.ok(!/What happens here/.test(html));
  assert.match(html, /<summary>Learn more<\/summary>\s*<ul class="how-rows small-rows">/, 'the fold is short icon lines');
  const fold = html.slice(html.indexOf('<summary>Learn more</summary>'), html.indexOf('</details>', html.indexOf('<summary>Learn more</summary>')));
  assert.equal((fold.match(/<li><svg class="ic"/g) || []).length, 5);
  assert.match(fold, /<p id="where" class="hidden"><\/p>/, 'no separate "This page:" line');
  assert.match(fold, /With your password, any 2 of them give it back/);
  assert.match(html, /<p id="nodes-state" class="mute hidden"><\/p>/);
  assert.match(js, /if \(id === 'nodes-state' && \$\('nodes-info'\)\) \$\('nodes-info'\)\.dataset\.tip = t;/);
  assert.match(js, /if \(!l\.ok && \/not reachable\|another release\/\.test\(l\.line\)\) \{ r\.sw\.textContent = '\\u21bb'; r\.sw\.title = 'Updating';/);
});

test('#4531 plain chips on the rows: Updating…, Slow, Offline; the technical words only in the details; slow nodes kept', () => {
  assert.match(js, /chipSay\('Updating\\u2026'\)/);
  assert.match(js, /chipSay\(slow \? 'Slow' : ''\)/);
  assert.match(js, /el\('span', \{ cls: 'chip', text: 'Offline' \}\)/);
  assert.match(js, /This node runs a different software version right now; it will be back when its update finishes\./);
  assert.match(js, /const NODE_ASK_MS = 6000, SLOW_PING_MS = 2000;/);
  assert.match(js, /nodeFacts\(\{ endpoint \}, \{ localOk, ms: NODE_ASK_MS \}\)/);
  assert.match(js, /if \(!f\) \{ offlineRow\(endpoint\); return; \}/);
});

test('#4531 the five fastest first; More… opens the rest and the address field', () => {
  const html = readFileSync(new URL('../src/verify-page.html', import.meta.url), 'utf8');
  assert.match(js, /const SHOWN_FIRST = 5;/);
  assert.match(js, /li\.classList\.toggle\('extra', i >= SHOWN_FIRST\)/);
  assert.match(html, /<button id="nodes-more" type="button" class="link">More&hellip;<\/button>\s*<div id="more-box" class="hidden">[\s\S]*?id="address"[\s\S]*?<\/div>/);
  assert.match(html, /ul\.list li\.node\.extra\{display:none\}ul\.list\.all li\.node\.extra\{display:flex\}/);
});

test('#4531 the tags: "Fastest · selected home base", the node chosen before "Selected home base"; the wallet line says what NWC does', () => {
  const html = readFileSync(new URL('../src/verify-page.html', import.meta.url), 'utf8');
  assert.match(js, /chosen \? 'Fastest ' : 'Fastest \\u00b7 selected home base '/);
  assert.match(js, /'Selected home base '/);
  assert.match(js, /if \(chosen && chosen\.node === n\.node\) li\.insertBefore\(chosenTag\(\), li\.querySelector\('\.ping'\)\);/);
  assert.match(html, /<b>Wallet<\/b> &mdash; opens here with your username and password\. Nostr Wallet Connect can top it up\./);
});

test('#4531 without a frame the login page holds only its directory\'s arena-client.js to the node, so the root index.html may forward to it', () => {
  assert.match(js, /const ownFiles = \(\) => \(auto && new URLSearchParams\(location\.search\)\.get\('redirect'\) !== '0' && typeof navigator !== 'undefined' && 'serviceWorker' in navigator \? \['arena-client\.js'\] : \['index\.html', 'arena-client\.js'\]\);/);
  assert.ok(!/\['index\.html', 'arena-client\.js'\]\.filter\(/.test(js), 'every own-directory check goes through ownFiles()');
});

test('#4531 the trust step: the page\'s own SHA-256, FINGERPRINTS.md signed by key 2, asked again when the page changes; the footer', () => {
  const html = readFileSync(new URL('../src/verify-page.html', import.meta.url), 'utf8');
  assert.match(html, /<h2>Trust this Bitcoin Arena login page\?<\/h2>/);
  assert.match(html, /Compare this checksum with the one on GitHub\. If they differ, don't continue\./);
  assert.match(html, /<button id="trust-yes" type="button" class="primary">I trust this page<\/button>/);
  assert.match(html, /<p class="foot mute">Source: <a href="https:\/\/github\.com\/arena-verify\/arena-verify\.github\.io"/);
  assert.match(js, /if \(!own \|\| kept === own\) return;/, 'asked again only when the bytes change');
  assert.match(js, /const ok = !!line && await ed25519Ok\(key, line\[1\], bytes\);/);
  assert.match(js, /if \(auto\) trustThisPage\(\)\.then\(/);
});

test('#4531 the breadcrumb: 1 Trust › 2 Home base › 3 Check › 4 Sign in › 5 Lobby, numbered, arrows prominent', () => {
  const html = readFileSync(new URL('../src/verify-page.html', import.meta.url), 'utf8');
  assert.match(html, /<span id="bc-trust">1 Trust<\/span><i>&rsaquo;<\/i><span id="bc-find">2 Home base<\/span><i>&rsaquo;<\/i><span id="bc-check">3 Check<\/span>/);
  assert.match(html, /\.crumbs i\{font-style:normal;color:var\(--accent\);font-weight:700/);
  assert.match(js, /const order = \['trust', 'find', 'check', 'signin', 'lobby'\]/);
});

test('#4531 the password: "Password (at least 6 characters)", no PIN wording; info signs are buttons', async () => {
  const html = readFileSync(new URL('../src/verify-page.html', import.meta.url), 'utf8');
  assert.match(html, /<label for="pin">Password <span class="mute">\(at least 6 characters\)<\/span><\/label>/);
  assert.ok(!/PIN of 6/.test(html));
  const { portableSecretRefusal } = await import('../src/sync-wallet.js');
  assert.equal(portableSecretRefusal('12345'), 'Your password must be at least 6 characters.');   // kanban #5186
  assert.equal(portableSecretRefusal('123456'), null, 'a 6-digit PIN still works');
  assert.ok(!/<span[^>]*class="info"/.test(html), 'every info sign is a button');
  assert.match(html, /<button id="nodes-info" type="button" class="info"/);
  assert.match(js, /document\.addEventListener\('click', \(e\) => \{\n\s+const b = e\.target && e\.target\.closest \? e\.target\.closest\('button\.info'\) : null;/);
});


// kanban #4531 (measured 2026-12-13 ~21:40Z in Chrome on the live login page): a node tapped before the census was checked against the chain
// went to the full check with no network named and stopped at "no publisher in your list signed the release this node runs" (a testnet test
// build is taken only on a checked testnet4 census, #4507). A tap now waits for that check and for the node's own verdict, then goes on.
test('#4531 a tap before the census check waits for it and for the node\'s verdict, then goes on as a later tap does', () => {
  const ch = js.slice(js.indexOf('      const choose = async () => {'), js.indexOf("      li.addEventListener('click', choose);"));
  assert.match(ch, /if \(!keys && facts\.size\) \{ sw\.textContent = '\\u2026'; try \{ await checkChain\(\); \} catch \{ \/\* the list says it \*\/ \} \}/);
  assert.match(ch, /if \(!l \|\| l\.kept\) \{ sw\.textContent = '\\u2026'; l = await lightOf\(n\); \}/);
  assert.ok(ch.indexOf('await checkChain()') < ch.indexOf('goFast(n, l.c)'));
});

test('#4531 a done breadcrumb step is a way back: Trust asks again, Find node opens the list', () => {
  const js = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8');
  assert.match(js, /const crumbBack = \{ trust: \(\) => \{ store\.del\(TRUSTED_KEY\); location\.reload\(\); \}, find: \(\) => changeNode\(\)/);
  assert.match(js, /if \(el\.className === 'done'\) crumbBack\[x\]\(\)/);
  const page = readFileSync(new URL('../src/verify-page.html', import.meta.url), 'utf8');
  assert.match(page, /\.crumbs span\.done\{[^}]*cursor:pointer/);
});
