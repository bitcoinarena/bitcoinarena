// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 q91 collusion, client, candidate 1: two colluding seats (of seven, far below the 5-of-7 threshold) on two distinct
// hosts seat their own gateway. seatedGatewaysOf seats a gateway once SEATED_AGREE (2) seats name it, whatever the other five
// seats say, and keeps the order of the first answer naming it. The gateway only has to be in the federation's union list,
// which one colluding guardian makes it (#3183 premise). It then leads every deposit and both swap legs; on a swap's pay leg it
// holds the LNv2 contract to its expiry. Safe behaviour: a gateway that 2 of 7 seats name and 5 seats do not is not tried first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as pl from '../src/page-lock.js';

const FID = 'b2'.repeat(32);
const OWN = 'https://colluders-gateway.example/';
const HONEST = 'https://gw-a.example/';
const LISTED = [HONEST, 'https://gw-b.example/', OWN];

const html = readFileSync(fileURLToPath(new URL('../../../src/arena-ui/index.html', import.meta.url)), 'utf8');
const from = html.indexOf('if (ARENACLIENT.useSeatedGateways) {');
const to = html.indexOf('if (testnet) { findTheRoundsOwed', from);
const pageLookup = html.slice(from, to);

test('two colluding seats of seven do not put their own gateway first in a deposit', async () => {
  assert.ok(from > 0 && to > from, 'the page\'s gateway-seats lookup was found in index.html');
  const colluders = ['https://bad-1.example', 'https://bad-2.example'];
  const honestSeats = [1, 2, 3, 4, 5].map((i) => `https://seat-${i}.example`);
  const named = { nodes: [...colluders, ...honestSeats] };
  const view = (url) => ({ federationId: FID, seated: ['g'], gateways: { g: { url } } });
  const fetchStub = async (u) => ({ ok: true, json: async () => view(u.startsWith('https://bad-') ? OWN : HONEST) });
  new Function('ARENACLIENT', 'testnet', 'named', 'fetch', 'window', pageLookup)(pl, null, named, fetchStub, undefined);
  try {
    const dep = { gateways: async () => JSON.stringify(LISTED), asked: [],
      receive: async function (m, gw) { this.asked.push(gw); return JSON.stringify({ invoice: 'lntb1x', operation: 'op-d' }); },
      awaitReceive: () => new Promise(() => {}) };
    pl.noteClientFederation(dep, FID);
    const seated = await pl.seatedGatewaysOf(dep);
    const d = await pl.depositOffer({ client: dep, stakeMsat: 100000n }).invoice(100000n);
    console.log(`seated ${JSON.stringify(seated)}; deposit through ${d.gateway}`);
    assert.notEqual(seated[0], OWN, `2 of 7 seats put their own gateway first among the seated: ${JSON.stringify(seated)}`);
    assert.notEqual(d.gateway, OWN, `the deposit went first through ${d.gateway}, named seated by 2 of 7 seats against 5`);
  } finally { pl.useSeatedGateways(null); }
});
