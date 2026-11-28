// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// #3250 the player's Lightning address: syntax, public hosts only, the wallet's answer, the rate limit, POST /lnaddress and GET /me, the rows of
// the payout lists, and the owner's bounty rule (2026-11-22): the best placed player with a valid address saved by one hour after the round.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { world, openRound, paidAttempt, keypair, logOf, signIn, MIN } from './server-helpers.mjs';
import { lnAddressSyntax, checkLnAddress, WHY, LN_CHECKS_PER_HOUR } from '../server/opr-lnaddress.mjs';
import { LN_CHECK_GAP_MS } from '../server/opr-service.mjs';
import { NO_LN_ADDRESS } from '../server/opr-payout.mjs';

const good = { tag: 'payRequest', callback: 'https://walletofsatoshi.com/lnurlp/x/callback', minSendable: 1000, maxSendable: 100000000000, metadata: '[]' };
const answer = (status, body, headers = {}) => ({ ok: status >= 200 && status < 300, status, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });

test('#3250 syntax: user@domain, lower case user [a-z0-9-_.+], a public domain, no IP literal, localhost, private name or port', () => {
  for (const ok of ['alice@walletofsatoshi.com', 'Alice@WalletOfSatoshi.com', 'a.b-c_d+e@getalby.com', 'x@sub.domain.co.uk']) assert.equal(lnAddressSyntax(ok).ok, true, ok);
  assert.equal(lnAddressSyntax('Alice@WalletOfSatoshi.com').address, 'alice@walletofsatoshi.com');
  for (const bad of ['', 'alice', 'alice@', '@wos.com', 'a@b@c.com', 'al ice@wos.com', 'a!@wos.com', 'a@wos', 'a@wos.com:8443', 'a@-wos.com', 'a@wos..com', 'a@wos.123'])
    assert.equal(lnAddressSyntax(bad).why, WHY.syntax, bad);
  for (const priv of ['a@127.0.0.1', 'a@10.0.0.5', 'a@localhost', 'a@wallet.local', 'a@box.lan', 'a@node.ts.net', 'a@127.0.0.1.nip.io', 'a@x.onion', 'a@192-168-1-1.sslip.io'])
    assert.notEqual(lnAddressSyntax(priv).ok, true, priv);
  assert.equal(lnAddressSyntax('a@127.0.0.1.nip.io').why, WHY.private);
});

test('#3250 the wallet: a payRequest is ok; a bad answer, a 404, a timeout, a redirect to a private host are refused with a short reason', async () => {
  const asked = [];
  const ok = await checkLnAddress('Alice@WalletOfSatoshi.com', { fetchFn: async (u) => { asked.push(u); return answer(200, good); } });
  assert.deepEqual(ok, { ok: true, address: 'alice@walletofsatoshi.com' });
  assert.deepEqual(asked, ['https://walletofsatoshi.com/.well-known/lnurlp/alice']);
  const why = async (fetchFn, o = {}) => (await checkLnAddress('alice@walletofsatoshi.com', { fetchFn, ...o })).why;
  assert.equal(await why(async () => answer(200, 'not json')), WHY.answer);
  assert.equal(await why(async () => answer(200, { ...good, tag: 'withdrawRequest' })), WHY.answer);
  assert.equal(await why(async () => answer(200, { ...good, callback: 'http://walletofsatoshi.com/cb' })), WHY.callback);
  assert.equal(await why(async () => answer(200, { ...good, callback: 'https://10.1.2.3/cb' })), WHY.callback);
  assert.equal(await why(async () => answer(200, { ...good, maxSendable: 999 })), WHY.amount);
  assert.equal(await why(async () => answer(200, { ...good, minSendable: 5000, maxSendable: 4000 })), WHY.amount);
  assert.equal(await why(async () => answer(404, { status: 'ERROR' })), WHY.unknown);
  assert.equal(await why(async () => answer(500, '')), WHY.silent);
  assert.equal(await why(async () => { throw Object.assign(new Error('x'), { code: 'ECONNREFUSED' }); }), WHY.silent);
  // a wallet that never answers: refused after the timeout, the fetcher's own signal aborted
  let aborted = false; const t0 = Date.now();
  assert.equal(await why((u, o) => new Promise(() => { o.signal.addEventListener('abort', () => { aborted = true; }); }), { timeoutMs: 150 }), WHY.silent);
  assert.ok(aborted && Date.now() - t0 < 2000);
  // redirects: followed by hand to a public https host; to a private one or plain http never asked
  const hops = [];
  const redir = (to) => async (u) => { hops.push(u); return hops.length === 1 ? answer(302, '', { location: to }) : answer(200, good); };
  assert.equal((await checkLnAddress('alice@walletofsatoshi.com', { fetchFn: redir('https://getalby.com/.well-known/lnurlp/alice') })).ok, true);
  assert.equal(hops[1], 'https://getalby.com/.well-known/lnurlp/alice');
  for (const to of ['https://127.0.0.1/x', 'https://192.168.1.10/x', 'http://getalby.com/x', 'https://localhost/x', 'https://169.254.169.254/latest']) {
    hops.length = 0;
    assert.equal(await why(redir(to)), WHY.private, to); assert.equal(hops.length, 1, to);
  }
  // a private domain is refused before any ask
  let n = 0; assert.equal((await checkLnAddress('a@127.0.0.1.nip.io', { fetchFn: async () => { n++; return answer(200, good); } })).why, WHY.private); assert.equal(n, 0);
});

test('#3250 the default fetcher: a name that leads home (localtest.me) is refused by its spelling, no network', async () => {
  assert.equal((await checkLnAddress('a@localtest.me')).why, WHY.private);
});
