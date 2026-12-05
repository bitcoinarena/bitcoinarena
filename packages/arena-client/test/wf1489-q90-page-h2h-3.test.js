// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 q90-page-h2h-3: in a FREE head-to-head round of protocol 28+ the page reveals through revealWhenCertified with committee = null (index.html
// writes the hidden record's committee only for a paying join). The seats certify no lock set there (certifiesLockSet: stakeMsat > 0) and answer
// { required: false }. ONE seat of the seven answering { required: true, certificate: <any hex>, entries: [the opponent only] } is then the
// "certified" set on the unsigned path (lockSetOfSeats: one host suffices on a one-host list such as tn4.../guardian-1..7), the page reads
// "your entry is not in the round's certified lock set", never posts its reveal, and the honest player FORFEITs while the opponent wins as
// the lone revealer. Safe behaviour: one seat's unsigned set does not stop the reveal the six other seats are asking for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { revealWhenCertified } from '../src/head-to-head.js';

const roundIdHex = 'aa'.repeat(32), mine = '11'.repeat(32), theirs = '22'.repeat(32);
const nodes = [1, 2, 3, 4, 5, 6, 7].map((i) => `https://tn4.example/guardian-${i}`);
const json = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });

test('q90-3: one seat\'s unsigned lock set in a free protocol-28 round does not keep the page from revealing', async () => {
  const posted = [];
  const fetcher = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes('/lock-set?')) return u.includes('guardian-4/')
      ? json(200, { required: true, certificate: 'ab'.repeat(40), entries: [theirs], certifiedAtMs: Date.now() })
      : json(200, { required: false });
    if (u.includes('/reveal?')) { posted.push(u); return json(201, { held: true, fresh: true }); }
    return json(404, {});
  };
  let t = Date.now();
  const said = await revealWhenCertified({ roundIdHex, entryIdHex: mine, move: 1, salt: new Uint8Array(32), nodes, committee: null, verify: null,
    entryCloseMs: t - 1000, fetcher, now: () => t, sleep: async (ms) => { t += ms; } });
  console.log('  MEASURED revealWhenCertified: ' + JSON.stringify({ notCertified: !!said.notCertified, void: !!said.void, why: said.why || null, reveals_posted: posted.length }));
  assert.ok(!said.notCertified, 'six seats say no lock set is required: one seat\'s unsigned set must not make the page drop its reveal (' + said.why + ')');
  assert.ok(posted.length >= 6, 'the reveal is posted to the seats');
});
