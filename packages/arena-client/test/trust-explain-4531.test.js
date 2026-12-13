// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE TRUST STEP'S OWN EXPLAINER (kanban #4531, the owner 2026-12-13): the signer line reads "✓ Signed by Bitcoin Arena (release key
// 7ef3d6e6…)" with the key linked to FINGERPRINTS.md on GitHub; under the trust card four short icon lines say why this step, what the
// checksum is, who signed it and how to host the page yourself; the general explainer shows only beside the node list and the sign-in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const js = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../src/verify-page.html', import.meta.url), 'utf8');
const built = readFileSync(new URL('../../../src/arena-ui/verify.html', import.meta.url), 'utf8');

test('#4531 the signer line names Bitcoin Arena and links the key to FINGERPRINTS.md on GitHub', () => {
  assert.doesNotMatch(html, /Signed by: <span id="trust-signer"/, 'no "Signed by:" label before the line');
  assert.match(js, /\['\\u2713 Signed by Bitcoin Arena \(', keyLink\(\), '\)'\]/);
  assert.match(js, /href: `\$\{FINGERPRINTS_GITHUB\}#:~:text=\$\{signed\.key\}`/);
  assert.match(js, /text: `release key \$\{signed\.key\.slice\(0, 8\)\}\\u2026`/);
  assert.match(js, /but this checksum is NOT listed - do not continue/);
});

test('#4531 four step lines under the trust card, shown with it and hidden after "I trust this page"', () => {
  const box = html.slice(html.indexOf('<div id="trust-explain"'), html.indexOf('</div>', html.indexOf('<div id="trust-explain"')));
  assert.ok(html.indexOf('<div id="trust-explain"') > html.indexOf('<section id="trust-step"'), 'under the trust card');
  assert.equal((box.match(/<li><svg class="ic"/g) || []).length, 4, 'four icon lines');
  for (const t of ['Why this step?', 'The checksum</b> is this page\'s fingerprint', 'Bitcoin Arena signed</b> this fingerprint', 'Don\'t want to trust GitHub?']) assert.ok(box.includes(t), t);
  assert.match(box, /<a href="https:\/\/arena-verify\.github\.io\/self-host\.html"[^>]*>Host it yourself<\/a>/);
  assert.match(js, /card\.className = 'step card'; \$\('trust-explain'\)\.className = '';/);
  assert.match(js, /card\.className = 'hidden'; \$\('trust-explain'\)\.className = 'hidden'; res\(\);/);
});

test('#4531 the general explainer only beside the node list and the sign-in', () => {
  assert.match(html, /<div id="how-general" class="card how hidden">/);
  assert.match(js, /\$\('how-general'\)\.className = id === 'nodes-step' \|\| id === 'signin-step' \? 'card how' : 'card how hidden';/);
  assert.ok(built.includes('<div id="trust-explain"') && built.includes('id="how-general"'), 'verify.html rebuilt from the source');
});

test('#4531 "How to check" in plain words: the number on GitHub is the one that counts', () => {
  const how = html.slice(html.indexOf('<details id="trust-how">'), html.indexOf('</details>', html.indexOf('<details id="trust-how">')));
  assert.doesNotMatch(how, /not with this card/);
  assert.match(how, /Open FINGERPRINTS\.md on GitHub and check the checksum there is the same as above\. \(A fake page could show any number &mdash; so the number on GitHub is the one that counts\.\)/);
  assert.doesNotMatch(html, /not with this line/);
});
