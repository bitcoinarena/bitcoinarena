// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 q92 outsider-faucet 1: THE NODE FAUCET KEEPS NO PART OF THE DAY FOR NETWORKS NOT SEEN YET (the players' #2827 rule, missing in faucetDecide).
// #2539/#2815 bound one network (an IPv6 /48 or an IPv4 /24) at half of FAUCET_DAY_CAP_SATS - so two networks (two VPS /24s, four addresses, 20 POST /faucet
// of 1.5M sat each, all to fresh tb1 addresses) take the whole 30M day, and every new node's installer elsewhere is refused until UTC midnight.
// Safe: after two strangers' networks, a new node operator on a third network is still paid the same day (as playerGrantDecide's new-network reserve does).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { faucetDecide, FAUCET_MAX_SATS, FAUCET_DAY_CAP_SATS } from '../src/faucet.js';

const CS = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const addr = (i) => { let s = ''; for (let n = i, k = 0; k < 38; k++, n = Math.floor(n / 32)) s = CS[n % 32] + s; return `tb1q${s}`; };
const NOW = Date.UTC(2026, 11, 4, 1);

test('wf1489-q92-1 node faucet: two networks cannot take the whole day from every other new node', () => {
  const book = { paid: [] };
  let sats = 0, n = 0;
  const ips = ['203.0.113.1', '203.0.113.2', '198.18.7.1', '198.18.7.2'];   // two /24s, two addresses each
  for (let i = 0; i < 60; i++) {
    const ip = ips[i % ips.length];
    const d = faucetDecide({ address: addr(5000 + i), sats: FAUCET_MAX_SATS, ip }, book, { nowMs: NOW + i * 1000 });
    if (!d.ok) continue;
    book.paid.push({ address: addr(5000 + i), ip, sats: d.sats, atMs: NOW + i * 1000 });
    sats += d.sats; n++;
  }
  const honest = faucetDecide({ address: addr(999999), sats: 300000, ip: '192.0.2.77' }, book, { nowMs: NOW + 120000 });
  console.log('  MEASURED:', JSON.stringify({ strangerRequests: n, strangerSats: sats, dayCap: FAUCET_DAY_CAP_SATS, nextHonestNode: honest }));
  assert.equal(honest.ok, true, `two strangers' networks took ${sats} of the day's ${FAUCET_DAY_CAP_SATS} sat and a new node on a third network is refused: ${honest.why}`);
});
