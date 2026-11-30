// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE ROLES SCREEN IN REACT (kanban #564): rendered on the server for what it shows, and its class driven for what it does - read the
// node's roles, a switch flipped, the change counted, Review asks the seat for the fee, Confirm sends it, Undo puts it back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RolesPanel, switchesOf, changedOf, askOf } from '../dist/test/roles.mjs';

const mine = { node: 'me', roles: ['game', 'verify', 'settlement'], guardianCapable: true };
const answers = { '/roles': { nodes: [mine] }, '/guardian': null, '/gateway-claim': { gatewayUrl: 'https://x/gateway/' }, '/liquidity-claim': null };

/** The class run without a DOM: setState applied at once, so each step can be checked. */
function driven(api) {
  const c = new RolesPanel({ api, node: 'me' });
  c.setState = (u) => { Object.assign(c.state, typeof u === 'function' ? u(c.state) : u); };
  return c;
}

test('what it shows: seven tiles, a switch for each advertised role, audit and custody, the gateway on, no save bar while nothing changed', () => {
  const was = switchesOf(mine);
  const html = renderToStaticMarkup(React.createElement(RolesPanel, { node: 'me', initial: { loaded: true, mine, gateway: answers['/gateway-claim'], was, now: { ...was } } }));
  assert.equal((html.match(/class="tile[ "]/g) || []).length, 7);
  for (const k of ['play', 'audit', 'settlement', 'custody']) assert.match(html, new RegExp(`id="rl-${k}"`));
  assert.match(html, /class="tile on" id="tile-play"/);
  // relay: always on, no switch (2026-10-26: "Clarify why relay is not default on. It should always be on")
  assert.doesNotMatch(html, /id="rl-relay"/);
  assert.match(html, /class="tile on" id="tile-relay"[\s\S]*?Every node does this: it serves round data to players and other nodes\. Always on\./);
  assert.match(html, />Manage →</, 'the gateway is on');
  assert.doesNotMatch(html, /savebar/);
});

test('what it does: read from the seat, a switch flipped and counted, Review asks for the fee, Confirm sends, Undo puts it back', async () => {
  const posts = [];
  const api = { get: async (p) => answers[p.replace('?quiet=1', '')], signed: async (action, args) => ({ action, args }),
    post: async (path, body) => { posts.push(body.args); return body.args.post ? { ok: true, update: { txid: 'ab'.repeat(32) } } : { ok: true, plan: { feeSats: 612 } }; } };
  const c = driven(api);
  await c.componentDidMount();
  assert.deepEqual([c.state.loaded, c.state.was], [true, { play: true, audit: false, settlement: true, relay: true, custody: true }]);
  c.toggle('settlement', false);
  assert.deepEqual(changedOf(c.state.was, c.state.now), ['settlement']);
  assert.match(renderToStaticMarkup(c.render()), /1 change not saved/);
  await c.review();
  assert.deepEqual([c.state.step, c.state.plan.feeSats], ['review', 612]);
  assert.match(renderToStaticMarkup(c.render()), /Fee <b>612 sat<\/b>/);
  await c.confirm();
  assert.equal(c.state.step, 'sent');
  assert.deepEqual(posts.filter((a) => !a.pending), [{ roles: ['game', 'verify', 'relay'], custody: true, post: false }, { roles: ['game', 'verify', 'relay'], custody: true, post: true }]);   // kanban #4043: the pending ask aside
  const d = driven(api); await d.componentDidMount(); d.toggle('play', false); d.undo();
  assert.deepEqual(changedOf(d.state.was, d.state.now), []);
});

test('a node not in the census yet: no switches, the reason said; the seat refusing the change is shown', async () => {
  const html = renderToStaticMarkup(React.createElement(RolesPanel, { node: 'me', initial: { loaded: true, mine: null, was: {}, now: {} } }));
  assert.doesNotMatch(html, /id="rl-/); assert.match(html, /isn.{1,6}t in the census yet/);
  const c = driven({ get: async (p) => answers[p.replace('?quiet=1', '')], signed: async () => ({}), post: async () => ({ ok: false, why: 'the bond wallet holds 200 sat' }) });
  await c.componentDidMount(); c.toggle('settlement', false); await c.review();
  assert.deepEqual([c.state.step, c.state.message], ['idle', 'the bond wallet holds 200 sat']);
  assert.deepEqual(askOf({ play: false, settlement: true, relay: false, custody: false }), { roles: ['settlement'], custody: false });
});

test('an unanswered /roles is not "not in the census": asked three times, then said, and Try again reads it (2026-10-22, guardian-6)', async () => {
  let calls = 0, down = true;
  const api = { get: async (p) => { if (p === '/roles') { calls++; if (down) throw new Error('502'); } return answers[p.replace('?quiet=1', '')]; } };
  const c = new RolesPanel({ api, node: 'me', pause: async () => {} });
  c.setState = (u) => { Object.assign(c.state, typeof u === 'function' ? u(c.state) : u); };
  await c.componentDidMount();
  assert.deepEqual([calls, c.state.loaded, c.state.unread], [3, true, true]);
  const html = renderToStaticMarkup(c.render());
  assert.doesNotMatch(html, /not in the census/); assert.doesNotMatch(html, /class="tile/); assert.match(html, /Couldn.{1,6}t load the roles/); assert.match(html, />Try again</);
  down = false;
  await c.retry();
  assert.deepEqual([c.state.unread, c.state.was], [false, { play: true, audit: false, settlement: true, relay: true, custody: true }]);
  assert.match(renderToStaticMarkup(c.render()), /class="tile on" id="tile-play"/);
});

test('a gateway that runs but holds no seat yet says Waiting, not Off (kanban #563, installer C 2026-10-21)', async () => {
  const api = { get: async (p) => ({ ...answers, '/gateway-claim': null })[p.replace('?quiet=1', '')], signed: async (action) => ({ action }),
    post: async (path) => (path === '/owner/services' ? { ok: true, services: [{ id: 'gateway', running: true }] } : { ok: true }) };
  const c = driven(api);
  await c.componentDidMount();
  assert.equal(c.state.gatewayRuns, true);
  const html = renderToStaticMarkup(c.render());
  assert.match(html, /id="tile-gateway"[\s\S]*?<span class="pill wait">Waiting<\/span>/);
  assert.match(html, /takes its federation&#x27;s gateway seat once the federation is founded and its peg-in counts/);
  assert.match(html, />Manage →</);
});

// WHAT IT WAITS FOR (2026-10-26, the owner on "Waiting": "What is it waiting for??" - "Clarify what it is waiting for")
test('a waiting gateway names what it waits for: the founding with its count, then its peg-in\'s confirmations', async () => {
  const { gatewayWaitsFor } = await import('../dist/test/roles.mjs');
  assert.equal(gatewayWaitsFor({ founding: { waiting: true, ready: 3, needed: 10 } }), 'Waiting for its federation to be founded: 3 of 10 nodes ready. Then it pegs in and takes the gateway seat.');
  assert.equal(gatewayWaitsFor({ pegIn: { txid: 'e6'.repeat(32), confirmations: 37, needed: 100 } }), 'Waiting for its peg-in: 37 of 100 confirmations. Then it takes the gateway seat.');
  assert.match(gatewayWaitsFor({ pegIn: { txid: 'e6'.repeat(32), credited: true } }), /peg-in is credited/);
  const api = { get: async (p) => ({ ...answers, '/gateway-claim': null, '/setup-status': { ok: true, founding: { waiting: true, ready: 3, needed: 10 } } })[p.replace('?quiet=1', '')], signed: async (action) => ({ action }),
    post: async (path) => (path === '/owner/services' ? { ok: true, services: [{ id: 'gateway', running: true }] } : { ok: true }) };
  const c = driven(api);
  await c.componentDidMount();
  assert.match(renderToStaticMarkup(c.render()), /id="tile-gateway"[\s\S]*?Waiting for its federation to be founded: 3 of 10 nodes ready/);
});

// QUIETLY, NO 404 IN THE CONSOLE (the 2026.1.9.11 install test): the claims asked with ?quiet=1, which the node answers 200 null when there is none
test('the claims are asked quietly', async () => {
  const asked = [];
  const c = driven({ get: async (p) => { asked.push(p); return answers[p.replace('?quiet=1', '')]; } });
  await c.componentDidMount();
  assert.deepEqual(asked.filter((p) => /claim/.test(p)), ['/gateway-claim?quiet=1', '/liquidity-claim?quiet=1']);
});

// SET UP GOES WHERE IT IS SET UP (kanban #729, the owner on 1.9.10: "trying to set up Lightning gateway or Liquidity provider redirects to
// the overview page without error, notice, or any meaningful information" - its links named card ids, #custody and #liquidity, which are
// no sections, so the area fell back to the Overview; 77488d99 made them section:card). Every tile's link names a section the area has
// and a card it draws; a node without custody is sent to the Custody card, since Services has no gateway row for it
test('every Set up / Manage link opens a section of the owner area and its card; the gateway of a node without custody goes to Custody', async () => {
  const { OwnerArea, SECTIONS } = await import('../dist/test/owner-area.mjs');
  const { goTo } = await import('../dist/test/roles.mjs');
  const area = renderToStaticMarkup(React.createElement(OwnerArea, { node: 'ab'.repeat(32), owner: 'cd'.repeat(32), claimedAtMs: 0, how: 'words', games: [],
    onShowWords() {}, onForget() {}, signManifest() {} }));
  const linksOf = (initial) => {
    const c = new RolesPanel({ node: 'me', initial: { loaded: true, ...initial } });
    return Object.fromEntries(c.tiles().filter((t) => t.section).map((t) => [t.k, t.section]));
  };
  const custody = linksOf({ mine, guardian: { guardian: true }, was: switchesOf(mine), now: switchesOf(mine) });
  const bare = linksOf({ mine: null, guardian: null, was: {}, now: {} });
  assert.deepEqual([custody.gateway, custody.liquidity, bare.gateway, bare.liquidity], ['services:svc-gateway', 'roles:liquidity', 'roles:custody', 'roles:liquidity']);
  for (const target of [custody.gateway, bare.gateway, bare.liquidity]) {
    const [section, card] = target.split(':');
    assert.ok(SECTIONS.some(([s]) => s === section), `${section} is a section`);
    if (card !== 'svc-gateway') assert.match(area, new RegExp(`id="${card}"`), `${card} is drawn in the area`);
  }
  assert.match(renderToStaticMarkup(React.createElement(RolesPanel, { node: 'me', initial: { loaded: true, mine: null, guardian: null, was: {}, now: {} } })),
    /id="tile-gateway"[\s\S]*?It runs on a custody node: add custody first\.[\s\S]*?<a class="go" href="#roles">Set up →<\/a>/);
  // the click: the section in the #, then its card scrolled to
  const was = [globalThis.location, globalThis.document, globalThis.setTimeout];
  try {
    const scrolled = [];
    globalThis.location = { hash: '#overview' };
    globalThis.document = { getElementById: (id) => ({ scrollIntoView: () => scrolled.push(id) }) };
    globalThis.setTimeout = (f) => f();
    let prevented = false;
    goTo('roles:custody')({ preventDefault: () => { prevented = true; } });
    assert.deepEqual([globalThis.location.hash, scrolled, prevented], ['roles', ['custody'], true]);
  } finally { [globalThis.location, globalThis.document, globalThis.setTimeout] = was; }
});

// GUARDING IS ON (kanban #731, the owner: "the guardian box is marked as Guarding which i assume is on, but has no green border showing its
// active and also the label should be green in that case"): measured on a node not in the census yet, its guardian running
test('a guarding node\'s Guardian tile is on: green border and a green Guarding pill, in the census or not', () => {
  const guardian = { guardian: true, endpoint: 'ws://127.0.0.1:18174' };
  for (const m of [null, { ...mine, guardianCapable: false }, mine]) {
    const was = switchesOf(m);
    const html = renderToStaticMarkup(React.createElement(RolesPanel, { node: 'me', initial: { loaded: true, mine: m, guardian, was, now: { ...was } } }));
    assert.match(html, /class="tile on" id="tile-custody"[\s\S]*?<span class="pill on">Guarding<\/span>/, `census row ${JSON.stringify(m)}`);
  }
  // no guardian and no custody in the census: off, as before
  const html = renderToStaticMarkup(React.createElement(RolesPanel, { node: 'me', initial: { loaded: true, mine: null, guardian: null, was: {}, now: {} } }));
  assert.match(html, /class="tile" id="tile-custody"[\s\S]*?<span class="pill">Off<\/span>/);
});
