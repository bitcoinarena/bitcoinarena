// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7468 (#6135): one node's malformed answer is left out, the others count.
// The fix of #4596 votes on `named.node` alone and then hands on the `named` OBJECT OF THE FIRST SEAT that named it
// (src/arena-ui/offline/index.html agree(): `votes.get(n.node) || { n: 0, named: n }`), and it reads every seat's tip with a bare Number().
// One seat that answers first with the RIGHT node and no lists has its copy shown: step 2 of the page reads roles.join and guardianOf.length
// and throws while drawing. One seat whose tip is an object without a number form makes agree() itself throw.
// SAFE: with six honest seats answering, the owner reaches "Yes, leave the network" whatever one seat's fields are.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const UI = new URL('../../../src/arena-ui/offline/', import.meta.url);
const HTML = readFileSync(new URL('index.html', UI), 'utf8');
const from = HTML.indexOf('<script type="module">');
const SRC = HTML.slice(from + '<script type="module">'.length, HTML.indexOf('</script>', from)).replace("import './react.js';", '');
// the page's own shipped component, out of its bundle (its class is what mount() renders)
const BUNDLE = readFileSync(new URL('react.js', UI), 'utf8');
const cls = /jsx\)\(([\w$]+),\{\.\.\.t\}\)/.exec(BUNDLE)[1];
const { Page } = await import('data:text/javascript;base64,' + Buffer.from(BUNDLE.replace(/export\{[^}]*\};?\s*$/, `export{${cls} as Page};`)).toString('base64'));

const VICTIM = 'ab'.repeat(32), KEY = 'cd'.repeat(32), TIP = 120000;
const honest = { node: '11'.repeat(32), tip: TIP, named: { node: VICTIM, endpoint: 'https://victim.example', operatorId: '', roles: ['game'], guardianOf: ['ee'.repeat(32)], held: false }, requests: [] };

/** Step 1 done as the owner does it, on the page's own get() over seven seats, seat 1 answering first with `first`; the component at step 2. */
async function ownerAtStepTwo(first) {
  const bodies = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`https://seat${i + 1}.example`, i ? honest : first]));
  let props = null;
  const window = { ARENACLIENT: { gatherHints: async () => ({ nodes: Object.keys(bodies) }), BOOTSTRAP_HINTS: [], localHostName: () => false,
    parseEmergencyCode: () => new Uint8Array(20), emergencySecret: () => new Uint8Array(32) },
  ARENA_CURVE: { pointX: () => Uint8Array.from(Buffer.from(KEY, 'hex')) }, ArenaEmergency: { mount: (_el, p) => { props = p; } } };
  const fetch = (url) => { const at = new URL(url).origin;
    return new Promise((ok) => setTimeout(() => ok(new Response(JSON.stringify(bodies[at]), { status: 200 })), at === 'https://seat1.example' ? 0 : 30)); };
  new Function('window', 'localStorage', 'fetch', 'document', 'location', SRC)(window, { getItem: () => null }, fetch, { getElementById: () => ({}) }, { hostname: 'bitcoinarena.io' });
  const p = new Page(props);
  p.setState = (u) => Object.assign(p.state, typeof u === 'function' ? u(p.state) : u);
  p.state.code = 'ARN-AAAA';
  await p.find();
  return p;
}
const words = (x) => (x === null || x === undefined || typeof x === 'boolean' ? '' : Array.isArray(x) ? x.map(words).join('') : typeof x !== 'object' ? String(x) : words(x.props && x.props.children) + ' ');
const drawn = (p) => { try { return words(p.render()); } catch (e) { return `(render threw: ${e.message})`; } };

test('control: seven honest seats - the owner sees the button that leaves', async () => {
  assert.match(drawn(await ownerAtStepTwo(honest)), /Yes, leave the network/);
});

test('one seat answering first with the right node and no roles or guardianOf list does not take the emergency page down', async () => {
  const p = await ownerAtStepTwo({ ...honest, named: { node: VICTIM } });
  assert.equal(p.state.found && p.state.found.node, VICTIM, 'the node seven seats name is found');
  assert.match(drawn(p), /Yes, leave the network/, 'step 2 cannot be drawn, so the owner cannot leave');
});

test('one seat whose tip has no number form does not discard the six honest answers', async () => {
  const p = await ownerAtStepTwo({ ...honest, tip: { valueOf: 1, toString: 1 } });
  assert.equal(p.state.found && p.state.found.node, VICTIM, `six honest answers thrown away: ${p.state.error}`);
});
