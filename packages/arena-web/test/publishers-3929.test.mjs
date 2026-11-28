// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE OWNER PAGE'S RELEASE PUBLISHERS (kanban #3929, spec §27A.10): the list with each id's 16 hex beside its name, the followed one, follow /
// remove / add (the id shown before it is added), auto update; a node from before the list is asked once - yes or no, neither preselected.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PublishersPanel } from '../dist/test/publishers.mjs';

const BA = { id: '51'.repeat(32), short: '5151515151515151', name: 'Bitcoin Arena', string: 'arena-publisher:eyJ9' };
const view = (o = {}) => ({ ok: true, path: '/h/release-publishers.json', exists: true, ask: false, follow: BA.id, auto_update: true, installsByItself: true, sentence: null, why: [],
  publishers: [{ ...BA, followed: true, threshold: 2, keys: 3, seq: 0, sources: ['https://testnet.bitcoinarena.io/release/latest.json'], bitcoinArena: true }], bitcoinArena: BA, ...o });
const panel = (first, answers = []) => {
  const sent = [], gets = [];
  const api = { get: async (p) => { gets.push(p); return p.startsWith('/owner/publishers?parse=') ? answers.shift() : first; } };
  const c = new PublishersPanel({ api, act: async (op) => { sent.push(op); return answers.shift(); } });
  c.setState = (u) => { Object.assign(c.state, typeof u === 'function' ? u(c.state) : u); };
  return { c, sent, gets, html: () => renderToStaticMarkup(React.createElement(PublishersPanel, { initial: { ...c.state } })) };
};

test('#3929 the list: name with its id beside it, the followed one, follow and remove are signed changes', async () => {
  const p = panel(view(), [view({ follow: null, installsByItself: false, sentence: 'This node will not update by itself until you add a publisher.' })]);
  await p.c.componentDidMount();
  const h = p.html();
  assert.match(h, /Bitcoin Arena<\/b> <code title="5151[0-9]*">5151515151515151<\/code>/);
  assert.match(h, /followed/); assert.match(h, /2 of 3 keys/); assert.equal(/publishers-ask/.test(h), false, 'no question on a node with its list');
  await p.c.act({ follow: null });
  assert.deepEqual(p.sent, [{ follow: null }]);
  assert.match(p.html(), /will not update by itself until you add a publisher/);
});

test('#3929 a node from before the list is asked once, yes or no, nothing preselected', async () => {
  let asked = null;
  const p = panel(view({ exists: false, ask: true }), [view()]);
  p.c.props.onAsk = (open) => { asked = open; };
  await p.c.componentDidMount();
  assert.equal(asked, true);
  const h = p.html();
  assert.match(h, /id="publishers-ask"[\s\S]*Trust Bitcoin Arena \(5151515151515151\) as a release publisher and take its updates automatically\?/);
  assert.match(h, /id="publishers-yes"[^>]*>Yes<[\s\S]*id="publishers-no"[^>]*>No</);
  await p.c.act({ answer: true });
  assert.deepEqual(p.sent, [{ answer: true }]); assert.equal(asked, false);
});

test('#3929 a publisher is added from its string only after its id is shown', async () => {
  const id = 'ab'.repeat(32);
  const p = panel(view(), [{ ok: true, id, short: id.slice(0, 16), name: 'Other', genesis: { threshold: 2, keys: ['k1', 'k2'] }, sources: [] }, view()]);
  await p.c.componentDidMount();
  assert.match(p.html(), /id="publishers-add-go" disabled=""/, 'nothing to add yet');
  await p.c.previewAdd('arena-publisher:xyz');
  assert.match(p.html(), new RegExp(`This is <b>Other</b>, id <code>${id}</code> \\(2 of 2 keys\\)`));
  assert.equal(/id="publishers-add-go" disabled=""/.test(p.html()), false);
  await p.c.act({ add: 'arena-publisher:xyz' });
  assert.deepEqual(p.sent, [{ add: 'arena-publisher:xyz' }]);
});
