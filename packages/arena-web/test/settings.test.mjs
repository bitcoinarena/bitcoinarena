// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// SETTINGS' OWN CARDS IN REACT (kanban #564): the name (Update only for a new one), the client logs said once copied, the seed card's
// backup line and restore answer, and the account card that says what the wallet holds and waits for "I have my 24 words".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NameCard, LogsCard, SeedCard, AccountCard, ConfirmedFederationsCard, DonationCard, ItemsShareCard, DebugCard, RescanCard, ReferralCard } from '../dist/test/settings.mjs';

const live = (C, props) => { const c = new C(props); c.setState = (u) => Object.assign(c.state, typeof u === 'function' ? u(c.state) : u); return c; };
const html = (c) => renderToStaticMarkup(React.createElement(React.Fragment, null, c.render()));

test('the name: the current one shown, Update only for another, the lobby\'s answer said', () => {
  const said = [];
  const n = live(NameCard, { current: 'brave-otter-0042', onUpdate: (t) => { said.push(t); return ''; } });
  assert.match(html(n), /<input id="arena-name-field" type="text" autoComplete="off" spellCheck="false" maxLength="24" value="brave-otter-0042"\/><button id="arena-name-update" type="button" class="primary" disabled="">Update<\/button>/i);
  n.state.typed = ' satoshi ';
  assert.match(html(n), /<button id="arena-name-update" type="button" class="primary">Update<\/button>/);
  n.update();
  assert.deepEqual(said, ['satoshi']);
  assert.match(html(n), /<div class="muted">Updated\.<\/div>/);
});

test('the logs and the seed card: what the page answers is said', async () => {
  const l = live(LogsCard, { onCopy: async () => 'copied 412 lines' });
  await l.copy();
  assert.match(html(l), /<div class="muted">copied 412 lines<\/div>/);
  const s = live(SeedCard, { backup: '', onShow() {}, onRestore: (t) => (t === 'ok' ? { ok: true } : { ok: false, why: 'not 24 words' }) });
  assert.match(html(s), /<div class="muted" id="arena-settings-backup">This wallet is backed up\.<\/div><button id="arena-phrase-show" type="button" class="primary">Show seed phrase<\/button>/);
  s.state.text = 'x'; s.restore(); assert.match(html(s), /<div class="muted">not 24 words<\/div>/);
  s.state.text = 'ok'; s.restore(); assert.match(html(s), /<div class="muted">restored - reloading<\/div>/);
});

test('the account: the risk below the button, what it holds said, Delete only once the words are kept', () => {
  let gone = 0;
  const a = live(AccountCard, { who: 'This wallet\'s key is its 24 words, kept in this browser.', holds: () => 'This wallet holds 2,100 sat. Withdraw it first.',
    onDelete: () => ({ ok: true }), onDeleted: () => gone++ });
  let h = html(a);
  assert.ok(h.indexOf('id="arena-acct-risk"') > h.indexOf('id="arena-acct-delete"'), 'the risk line below the button');
  assert.match(h, /<button id="arena-acct-delete" type="button" class="danger">Delete this account from this browser<\/button>/);
  a.ask();
  h = html(a);
  assert.match(h, /<div class="risk">This wallet holds 2,100 sat\. Withdraw it first\.<\/div>/);
  assert.match(h, /<button id="arena-acct-go" type="button" class="primary danger" disabled="">Delete and log in again<\/button>/);
  a.state.saved = true; a.remove();
  assert.equal(gone, 1);
  assert.match(html(a), /Deleted from this browser - opening the start screen/);
  // kanban #7958: a payment begun since the question is said, and asked again, before anything is deleted
  let out = ''; const k = live(AccountCard, { who: '', holds: () => out, onDelete: () => ({ ok: true }), onDeleted: () => gone++ });
  k.ask(); k.state.saved = true; out = 'A payment is on its way.'; k.remove(); h = html(k);
  assert.equal(gone, 1); assert.match(h, /<div class="risk">A payment is on its way\.<\/div>/); assert.match(h, /id="arena-acct-go"[^>]* disabled=""/);
  k.state.saved = true; k.remove(); assert.equal(gone, 2);
});

test('the confirmed federations with Forget, none said; the community link; the donation and items shares as the page hands them; the debug switch', () => {
  const forgot = [];
  const h = (C, props) => renderToStaticMarkup(React.createElement(C, props));
  assert.match(h(ConfirmedFederationsCard, { list: [{ federation: 'ab'.repeat(32) }], onForget: (f) => forgot.push(f) }), /<div class="name-row"><code>abababababababab…<\/code><button type="button" data-federation="(ab){32}">Forget<\/button><\/div>/);
  assert.match(h(ConfirmedFederationsCard, { list: [], onForget() {} }), /<div class="muted">none<\/div>/);
  const f = new ConfirmedFederationsCard({ list: [{ federation: 'cd'.repeat(32) }], onForget: (x) => forgot.push(x) });
  f.render().props.children[2].props.children[0].props.children[1].props.onClick();
  assert.deepEqual(forgot, ['cd'.repeat(32)]);
  assert.match(h(DonationCard, { pct: 2, recipients: 'to 3 developers', onChange() {} }), /<option value="2" selected="">2%<\/option>.*<div class="muted">to 3 developers<\/div>/);
  const items = h(ItemsShareCard, { share: 20, lead: 'Your share', what: 'A 500 sat item costs 550 sat', onChange() {} });
  assert.deepEqual([...items.matchAll(/<option value="(\d+)"/g)].map((m) => Number(m[1])), [40, 30, 20, 10, 0]);
  assert.match(items, /<option value="20" selected="">20%<\/option>/);
  assert.match(h(DebugCard, { on: true, onToggle() {} }), /<input type="checkbox" id="arena-debug-feds" checked=""\/>/);
});

// MISSING MONEY? (kanban #595): Rescan shows its progress 1..100 % on the button and the bar while the page looks, then what came
// back and each order's line
test('the rescan: progress on the button and the bar while it runs, then what came back and each order', async () => {
  let step;
  const done = new Promise((r) => { step = r; });
  const c = live(RescanCard, { onRescan: async (onStep) => { onStep({ pct: 0, line: 'Rescanning… 1 of 4: Round 8464c5fd' }); onStep({ pct: 50, line: 'Rescanning… 3 of 4: Round 9412cdf9, order 2' });
    await done; return { line: '4 orders looked at · 100 sat brought back', rows: [{ key: 'a', text: 'Round 8464c5fd: 100 sat brought back' }] }; } });
  assert.match(html(c), /<button id="arena-rescan" type="button">Rescan<\/button>/);
  assert.doesNotMatch(html(c), /rescan-bar/);
  const running = c.run();
  let h = html(c);
  assert.match(h, /<button id="arena-rescan" type="button" disabled="">Rescanning… 50%<\/button>/);
  assert.match(h, /role="progressbar" aria-valuenow="50"[^>]*><span style="width:50%"><\/span>/);
  assert.match(h, /Rescanning… 3 of 4: Round 9412cdf9, order 2/);
  step(); await running;
  h = html(c);
  assert.match(h, /<button id="arena-rescan" type="button">Rescan<\/button>/);
  assert.match(h, /<div class="muted" id="arena-rescan-line">4 orders looked at · 100 sat brought back<\/div>/);
  assert.match(h, /<li>Round 8464c5fd: 100 sat brought back<\/li>/);
});

// YOUR REFERRAL LINK (kanban #681): the wallet's own link with Copy, what it earned as the page says it, and the page's answer to Copy;
// no wallet yet, no link
test('the referral link: the link, Copy, what it earned, the answer; none before a wallet', async () => {
  const link = 'https://testnet.bitcoinarena.io/?ref=02' + 'ab'.repeat(32);
  const c = live(ReferralCard, { link, earned: 'Earned so far: 12 sat from 3 payouts.', onCopy: async () => 'Copied.' });
  let h = html(c);
  assert.match(h, /<h3>Referral link<\/h3>/);
  assert.ok(h.includes(`<input id="arena-referral-link" type="text" readOnly="" value="${link}"/>`));
  assert.match(h, /<button id="arena-referral-copy" type="button" class="primary">Copy<\/button>/);
  assert.match(h, /<div class="muted" id="arena-referral-earned">Earned so far: 12 sat from 3 payouts\.<\/div>/);
  await c.copy();
  assert.match(html(c), /<div class="muted">Copied\.<\/div>/);
  h = html(live(ReferralCard, { link: '', onCopy: async () => '' }));
  assert.doesNotMatch(h, /arena-referral-copy/);
  assert.match(h, /Open or create your wallet first\./);
});

// kanban #2928: the page's CSS spaces the account card by id (the key line 12px above the Delete button); the card carries every id it names
test('the account card carries the ids the page CSS spaces it by', async () => {
  const { readFileSync } = await import('node:fs');
  const page = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  assert.match(page, /#arena-set-account #arena-acct-who \{ margin: 0 0 12px; \}/);
  const a = live(AccountCard, { who: 'This wallet\'s key is its 24 words, kept in this browser.', holds: () => '', onDelete: () => ({ ok: true }) });
  assert.match(html(a), /<div class="muted" id="arena-acct-who">This wallet&#x27;s key is its 24 words, kept in this browser\.<\/div><button id="arena-acct-delete"/);
  const before = html(a);
  a.ask();
  const h = before + html(a);   // Delete shows before the ask, the confirm after it
  for (const id of new Set([...page.matchAll(/#arena-set-account #(arena-acct-[a-z]+)/g)].map((m) => m[1]))) assert.ok(h.includes(`id="${id}"`), id);
});

// kanban #3698 (report #462): the field takes no more than the lobby's rule (arena-protocol LOBBY_NAME_MAX, 24), and a refused name
// stays in the field with the reason said as an error, not swapped back for the old name.
test('#3698 the name field holds at most LOBBY_NAME_MAX characters; a refusal keeps the typed name and says why in red', async () => {
  const { LOBBY_NAME_MAX } = await import('../../arena-protocol/src/lobby-name.js');
  const n = live(NameCard, { current: 'brave-otter-0042', onUpdate: (t) => (t.length > 3 ? 'a name is at most 3 characters' : '') });
  assert.match(html(n), new RegExp(`id="arena-name-field"[^>]*maxLength="${LOBBY_NAME_MAX}"`));
  n.state.typed = 'satoshi-nakamoto';
  n.update();
  assert.equal(n.state.typed, 'satoshi-nakamoto', 'the refused name stays in the field');
  assert.match(html(n), /value="satoshi-nakamoto"/);
  assert.match(html(n), /<div class="muted bad" role="alert" style="color:#f85149">a name is at most 3 characters<\/div>/);
  n.state.typed = 'sat';
  n.update();
  assert.equal(n.state.typed, null, 'taken: the field shows the current name again');
  assert.match(html(n), /<div class="muted">Updated\.<\/div>/);
});
