// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #6011 (live 2026-12-20 19:19Z, Next Block hosted at seat3 after the seat roll that brought #5970): "Not played: the seats refused the
// session: a hosted client asks nobody outside the round (seat-host.tail0000aa.ts.net)". The pinned shell lets its session reach only the origins
// of the handoff's committee; #4902 added, after the ranks, each origin the drawn committee names. The drawn committee's endpoints are the census
// entries' with a newer signed address announcement over them (seatEndpointsOf, announced), and since #5970 every seat announces its public
// address after its advert update - so the drawn committee named only public origins and no tailnet door was handed, while the session (Client.at)
// still reaches the endpoint the bond's advert names (wss://seat-host.tail0000aa.ts.net/guardian-N). The page now carries each member's advert
// endpoint beside it (`advert`) and hands its origin as a door too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { seatEndpointsOf } from '../src/bootstrap.js';

const root = (p) => fileURLToPath(new URL('../../../' + p, import.meta.url));
const html = readFileSync(root('src/arena-ui/index.html'), 'utf8');
const lines = html.split('\n');
const doorsLine = lines.find((l) => /const handoffCommitteeWithDoors = \(ranks, drawn, max\) =>/.test(l));
const withDoors = new Function('URL', `${doorsLine.trim()}; return handoffCommitteeWithDoors;`)(URL);
// window.ARENA_HOSTED_COMMITTEE as the page defines it, run against the real seatEndpointsOf
const from = lines.findIndex((l) => /window\.ARENA_HOSTED_COMMITTEE = async \(roundIdHex, round, nodes[^)]*\) =>/.test(l));
const to = lines.findIndex((l, i) => i > from && l === '    };');
const hostedSrc = lines.slice(from, to + 1).join('\n');

const hex = (b) => Buffer.from(b).toString('hex');
const key = (n) => new Uint8Array(32).fill(n);
const PUBLIC = (n) => `https://seat${n}.testnet.bitcoinarena.io`;
const FUNNEL = (n) => `wss://seat-host.tail0000aa.ts.net/guardian-${n}`;
const ADVERT_MS = Date.parse('2026-12-19T08:00:00Z');
// the census as the seats hold it after protocol 42's advert updates: every member's advert names its tailnet Funnel path
const census = [5, 1, 3].map((n) => ({ pubkey: key(n), advert: { endpoint: FUNNEL(n), timestamp: ADVERT_MS } }));
// and after #5970 each seat's own announcement, signed again after that advert, names its public address
const announced = new Map([5, 1, 3].map((n) => [hex(key(n)), { node: hex(key(n)), endpoint: PUBLIC(n), atMs: ADVERT_MS + 60000 }]));

async function hostedCommittee() {
  const W = { ARENA_ANNOUNCED: announced };
  const ARENACLIENT = { toHex: hex, checkedCensusFor: () => census, seatEndpointsOf, localHostName: () => false };
  const prepRound = () => ({ signer: Promise.resolve({ derived: { committees: { game: census.map((e) => e.pubkey) } } }) });
  runInNewContext(hostedSrc, { window: W, ARENACLIENT, prepRound, location: { hostname: 'seat2.testnet.bitcoinarena.io' }, Promise, setTimeout: (f, ms) => { const t = setTimeout(f, ms); t.unref(); return t; }, Error });
  return W.ARENA_HOSTED_COMMITTEE('ab'.repeat(32), {}, []);
}
const shellOf = (src) => { const W = {}; runInNewContext(src, { window: W, URL, btoa, globalThis: W }); return W.NB_HOSTED; };
const N = shellOf(readFileSync(root('tools/hosted-nextblock/shell.js'), 'utf8'));
// the shell's own rule, origin only, as the pinned v12 shell (asset 6559b031) has it: the address's http(s) origin is one of the handed seats'
const v12Inside = (u, inside) => { const x = new URL(u); const o = x.protocol === 'wss:' ? 'https://' + x.host : x.protocol === 'ws:' ? 'http://' + x.host : x.origin; return inside.includes(o); };

test('#6011 the hosted committee carries each member\'s advertised endpoint beside its announced one', async () => {
  const c = await hostedCommittee();
  assert.deepEqual(c.map((x) => x.endpoint), [5, 1, 3].map(PUBLIC), 'the announced public addresses, as before');
  assert.deepEqual(c.map((x) => x.advert), [5, 1, 3].map((n) => FUNNEL(n).replace(/^wss:/, 'https:')), 'the advert endpoint the session reaches');
});

test('#6011 with every member announced at its public address the handoff still hands the advert\'s tailnet origin, after the ranks', async () => {
  const drawn = await hostedCommittee();
  const ranks = drawn.map((x) => ({ node: x.node, endpoint: x.endpoint }));
  const handed = withDoors(ranks, drawn, 16);
  assert.deepEqual(handed.slice(0, 3), ranks, 'the ranks first, unchanged');
  assert.equal(handed.length, 4, 'one more entry: the Funnel origin, once');
  assert.equal(handed.length <= 16, true);
  const play = 'https://seat3.testnet.bitcoinarena.io/play/' + 'ab'.repeat(32);
  const inside = ['https://seat3.testnet.bitcoinarena.io'].concat(N.seatsOf({ committee: handed }));
  // the pinned v12 shell reduces each handed endpoint to its origin itself
  const originOf = (u) => new URL(u.replace(/^ws(s?):/, 'http$1:')).origin;
  const insideV12 = ['https://seat3.testnet.bitcoinarena.io'].concat(handed.map((c) => originOf(c.endpoint)));
  for (const u of [FUNNEL(5) + '/ws', FUNNEL(1).replace(/^wss:/, 'https:') + '/round', FUNNEL(3).replace(/^wss:/, 'https:') + '/entry'])
    assert.equal(v12Inside(u, insideV12), true, 'pinned v12 rule: ' + u + ' is inside the round');
  assert.equal(v12Inside('https://other.tail0000aa.ts.net/x', insideV12), false, 'pinned v12 rule: another host stays outside');
  // the tree shell keeps the path (#6074): the handed door is inside from the start; another seat's door behind the same host once the session has
  // proved it, before it is asked (#4902), and not before
  assert.equal(N.outsideOf(FUNNEL(5) + '/ws', play, inside), null, 'tree shell: the handed door is inside the round');
  for (const [n, path] of [[1, '/round'], [3, '/entry']]) {
    const door = FUNNEL(n).replace(/^wss:/, 'https:');
    assert.notEqual(N.outsideOf(door + path, play, inside), null, 'tree shell: ' + door + ' is outside before its proof');
    assert.equal(N.admitProven(inside, FUNNEL(n)), door, 'tree shell: the proven door is admitted');
    assert.equal(N.outsideOf(door + path, play, inside), null, 'tree shell: ' + door + path + ' is inside the round');
  }
  assert.notEqual(N.outsideOf('https://mempool.space/api/v1/fees/recommended', play, inside), null, 'a third party stays outside');
  assert.notEqual(N.outsideOf('https://other.tail0000aa.ts.net/x', play, inside), null, 'another tailnet host stays outside');
});

test('#4902 still holds: a committee drawn at the Funnel paths hands that origin once and never past the bound', () => {
  const drawn = [5, 1, 3].map((n) => ({ node: hex(key(n)), endpoint: FUNNEL(n) }));
  const ranks = [5, 1, 3].map((n) => ({ node: hex(key(n)), endpoint: PUBLIC(n) }));
  assert.equal(withDoors(ranks, drawn, 16).length, 4);
  assert.equal(withDoors(ranks, drawn, 3).length, 3);
  assert.equal(withDoors(drawn, drawn, 16).length, 3);
});
