// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4902 (live 2026-12-14 08:51Z, Next Block v12 hosted at seat5, a free round): "Not played: the seats refused the session: a hosted client
// asks nobody outside the round (seat-host.tail0000aa.ts.net)". The pinned Next Block shell (v12, asset 6559b031) lets its session reach only the
// origins of the handoff's committee; its session (Client.at) proves a member's bond and reaches the endpoint the bond's advert names. On testnet4
// every member's on-chain advert and advert update name a Funnel path (wss://seat-host.tail0000aa.ts.net/guardian-5), and the login page hands the
// committee at the members' verified public addresses (seat5.testnet.bitcoinarena.io, kanban #4708) - so the session's first ask was refused.
// The page (served by the seats: a page roll, no new manifest) now hands, after the ranks, one entry per further origin the drawn committee names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { handoffMake, handoffCheck } from '../src/handoff.js';

const root = (p) => fileURLToPath(new URL('../../../' + p, import.meta.url));
const html = readFileSync(root('src/arena-ui/index.html'), 'utf8');
const line = html.split('\n').find((l) => /const handoffCommitteeWithDoors = \(ranks, drawn, max\) =>/.test(l));
const withDoors = line ? new Function('URL', `${line.trim()}; return handoffCommitteeWithDoors;`)(URL) : null;
const k = (n) => n.repeat(64).slice(0, 64);
// the draw as the page verified it (census endpoints), and the ranks at the verified public addresses (#4708)
const drawn = [['5', 'guardian-5'], ['1', 'guardian-1'], ['3', 'guardian-3']].map(([n, p]) => ({ node: k(n), endpoint: `wss://seat-host.tail0000aa.ts.net/${p}` }));
const ranks = [{ node: k('5'), endpoint: 'https://seat5.testnet.bitcoinarena.io' }, { node: k('1'), endpoint: 'https://seat1.testnet.bitcoinarena.io' }, { node: k('3'), endpoint: 'https://seat3.testnet.bitcoinarena.io' }];
const DOOR = 'https://seat-host.tail0000aa.ts.net/guardian-5';
const shellOf = (src) => { const W = {}; runInNewContext(src, { window: W, URL, btoa, globalThis: W }); return W.NB_HOSTED; };
const shells = [['tree', root('tools/hosted-nextblock/shell.js')], ['pinned v12', root('packages/nextblock/hosted-v12/assets/6559b0318e558745a5d7e3586e2303114ee0e9b362865158f3d9ecd317f1c894.js')]]
  .filter(([, p]) => existsSync(p)).map(([n, p]) => [n, shellOf(readFileSync(p, 'utf8'))]);

test('#4902 the handoff keeps the ranks first and adds the drawn committee\'s own origin once, after them', () => {
  assert.ok(withDoors, 'the page defines handoffCommitteeWithDoors');
  const c = withDoors(ranks, drawn, 16);
  assert.deepEqual(c.slice(0, 3), ranks, 'the ranks as before, in rank order');
  assert.deepEqual(c.slice(3), [{ node: k('5'), endpoint: 'https://seat-host.tail0000aa.ts.net/guardian-5' }], 'one more entry: the Funnel origin, once');
  assert.deepEqual(withDoors(drawn, drawn, 16).length, 3, 'nothing added when the ranks already are at those origins');
  assert.equal(withDoors(ranks, drawn, 3).length, 3, 'never past the bound');
  const h = handoffMake({ roundId: 'ab'.repeat(32), entryId: 'cd'.repeat(32), gameId: 'cc'.repeat(32), clientHash: 'f3'.repeat(32), sessionKeyPkcs8: '00'.repeat(48),
    committee: c, name: 'p', hoster: { node: k('5'), rank: 1 }, expiresMs: Date.now() + 60000, back: 'https://seat2.testnet.bitcoinarena.io/site/' });
  assert.equal(handoffCheck(h).ok, true, 'a handoff a hosted client takes');
});

test('#4902 the pinned shell then counts the door its session proves as inside the round (and a third party still outside)', () => {
  assert.ok(shells.length >= 1);
  for (const [name, N] of shells) {
    const play = 'https://seat5.testnet.bitcoinarena.io/play/' + 'ab'.repeat(32);
    const before = ['https://seat5.testnet.bitcoinarena.io'].concat(N.seatsOf({ committee: ranks }));
    assert.notEqual(N.outsideOf(DOOR + '/round', play, before), null, name + ': with the ranks alone the door is outside (the live refusal)');
    const inside = ['https://seat5.testnet.bitcoinarena.io'].concat(N.seatsOf({ committee: withDoors(ranks, drawn, 16) }));
    for (const u of [DOOR + '/round', 'wss://seat-host.tail0000aa.ts.net/guardian-5/ws'])
      assert.equal(N.outsideOf(u, play, inside), null, name + ': ' + u);
    // another seat's door behind the handed host: v12 knows origins only, so it is inside with the handed one. The tree shell keeps the path (#6074):
    // that door is inside once the session has proved it, and not before
    const other = 'https://seat-host.tail0000aa.ts.net/guardian-1/entry';
    if (name === 'tree') {
      assert.notEqual(N.outsideOf(other, play, inside), null, name + ': a door not handed and not proven is outside');
      assert.equal(N.admitProven(inside, 'wss://seat-host.tail0000aa.ts.net/guardian-1'), 'https://seat-host.tail0000aa.ts.net/guardian-1', name + ': the proven door is admitted');
    }
    assert.equal(N.outsideOf(other, play, inside), null, name + ': ' + other);
    assert.deepEqual([...N.seatsOf({ committee: withDoors(ranks, drawn, 16) }).slice(0, 3)], ranks.map((r) => r.endpoint), name + ': the seats asked first are the ranks\'');
    assert.notEqual(N.outsideOf('https://mempool.space/api/v1/fees/recommended', play, inside), null, name + ': a third party stays outside');
  }
});
