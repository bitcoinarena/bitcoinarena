// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SEATED GUARDIAN PUBLISHES ITS COPY OF A HALTED FEDERATION'S SPENT-NOTE SET (§23A.5 liquidation step 1): "The
// guardians still seated publish, signed, their copy of the federation's spent-note set (the nonces the consensus has already
// redeemed) as of the last session they hold."
//
// The node runs its guardian (§23A.2), so it asks it, as the guardian's admin, directly over the guardian's socket (`endpoint`;
// see produceSpentSet) or else through a fedimint-cli client, at the fork's admin endpoint
// `blwp_spent_nonces` of its MINTV2 module (tools/fedimint-spent-nonces.patch; our federations run mintv2, not mint) and the public `session_count` - both over a client of that federation:
//   fedimint-cli --data-dir <client> dev api blwp_spent_nonces_page '{"after":<nonce>,"limit":N}' --module mintv2 --peer-id <own id> --password <admin password>
//   fedimint-cli --data-dir <client> dev api session_count null --peer-id <own id>
// The guardian's id is its config's `identity` (local.json), its password the `admin-password` beside it. The copy is signed with
// the node key (spent-set.js signSpentSet) and posted to every seat's POST /liquidations/spent-set, its own included.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { schnorr } from '@noble/curves/secp256k1.js';
import { encodeSpentSet, signSpentSet } from '../../arena-protocol/src/spent-set.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { wsGuardianCall } from './halts.js';
import { textHead } from './peer-read.js';

// the guardian's password never in a reason (an exec error's message is the whole command line, --password with it)
const runCli = (bin, args, env) => new Promise((done) => execFile(bin, args, { timeout: 120000, maxBuffer: 1 << 26, env },
  (err, out, errOut) => done({ ok: !err, out: String(out), err: String(errOut || (err && err.message) || '').replace(/(--password[ =])\S+/g, '$1<hidden>') })));

/** What `dev api` printed: the JSON value, or its `value` field where the CLI wraps it. */
const valueOf = (out) => { const j = JSON.parse(out); return j && typeof j === 'object' && !Array.isArray(j) && 'value' in j ? j.value : j; };

// THE SPENT SET IN PAGES (kanban #4010): federation A's whole set in one answer outgrew the guardian's response limit - every
// blwp_spent_nonces answered "Response is too big" - so it is read through the fork's blwp_spent_nonces_page { after, limit }
// -> { nonces, next } (tools/fedimint-spent-nonces.patch). 10,000 nonces are ~0.7 MB of JSON: under the 1 MiB this node reads of
// one guardian answer (ws-dial.js GUARDIAN_ANSWER_MOST) and the guardian's own 10 MB. A guardian built before the pages has only
// the whole-set endpoint, which a small set still fits: asked only when the paged one is unknown there.
export const SPENT_PAGE_NONCES = 10000;
const PAGES_MOST = 100000;   // 10^9 nonces: never reached, it only bounds a guardian that keeps naming a next page
const unknownMethod = (why) => /method not found|-32601|invalid rpc id|unknown method/i.test(String(why));

/**
 * Reads every page with `page(after)` -> { nonces: [hex], next: hex|null } until `next` is null. Each nonce must come after the
 * one before it (the guardian's key order, the nonce's bytes ascending) and `next` must be the page's last nonce, so a page
 * skipped, repeated or out of order is said rather than signed. Answers the hex nonces, or throws why not.
 */
export async function readSpentPages(page) {
  const all = [];
  let after = null;
  for (let n = 0; n < PAGES_MOST; n++) {
    const got = await page(after);
    if (!got || typeof got !== 'object' || !Array.isArray(got.nonces)) throw new Error('a spent-set page is not { nonces, next }');
    for (const h of got.nonces) {
      const x = String(h).toLowerCase();
      if (all.length && !(x > all[all.length - 1])) throw new Error(`the guardian's pages are not in order at ${x.slice(0, 16)}`);
      if (after && !(x > after)) throw new Error(`a page started at or before the nonce it was asked after (${x.slice(0, 16)})`);
      all.push(x);
    }
    if (got.next === null || got.next === undefined) return all;
    const next = String(got.next).toLowerCase();
    if (!got.nonces.length || next !== all[all.length - 1]) throw new Error('a page named a next nonce that is not its last');
    after = next;
  }
  throw new Error(`the guardian named more than ${PAGES_MOST} pages`);
}

/**
 * THE COPY. `guardianDir` this node's guardian data dir; `clientDir` a fedimint-cli client of the federation; `federationId` hex;
 * `nodeSecret` 32 bytes. Answers { ok, copy: { spentSet hex, signature hex }, session, nonces } or why not.
 */
export async function produceSpentSet({ guardianDir, clientDir = null, endpoint = null, cli = 'fedimint-cli', federationId, nodeSecret, mintModule = 'mintv2', run = runCli, call = wsGuardianCall, env = process.env, pageNonces = SPENT_PAGE_NONCES }) {
  let peer, password;
  try { peer = JSON.parse(readFileSync(join(guardianDir, 'local.json'), 'utf8')).identity; password = readFileSync(join(guardianDir, 'admin-password'), 'utf8').trim(); }
  catch (e) { return { ok: false, why: `this node's guardian config is not readable: ${e.message}` }; }
  if (!Number.isInteger(peer)) return { ok: false, why: 'the guardian config names no identity' };
  let nonces, sessions;
  if (endpoint) {
    // ITS OWN GUARDIAN, ASKED DIRECTLY over the guardian's socket (kanban #326, rehearsal 17, 2026-10-23 01:4xZ): a client of a halted
    // federation can no longer be joined - T2's config download failed on its two missing guardians - and a halted federation is the
    // only one a spent set is for. The mint module's instance id is read from the guardian's own client config.
    let id;
    try { const mods = JSON.parse(readFileSync(join(guardianDir, 'client.json'), 'utf8')).modules || {};
      id = Object.keys(mods).find((k) => String((mods[k] && (mods[k].kind || (mods[k].config && mods[k].config.kind))) || '') === mintModule); }
    catch (e) { return { ok: false, why: `this node's guardian client config is not readable: ${e.message}` }; }
    if (id === undefined) return { ok: false, why: `the guardian's federation has no ${mintModule} module` };
    try {
      nonces = await readSpentPages((after) => call(endpoint, `module_${id}_blwp_spent_nonces_page`, { auth: password, params: { after, limit: pageNonces } }));
    } catch (e) {
      if (!unknownMethod(e.message)) return { ok: false, why: `the guardian did not answer its spent nonces: ${String(e.message).slice(0, 200)}` };
      try { nonces = await call(endpoint, `module_${id}_blwp_spent_nonces`, { auth: password }); }   // a guardian without the pages
      catch (e2) { return { ok: false, why: `the guardian did not answer its spent nonces: ${String(e2.message).slice(0, 200)}` }; }
    }
    try { sessions = await call(endpoint, 'session_count'); }
    catch (e) { return { ok: false, why: `the guardian did not answer its session count: ${String(e.message).slice(0, 200)}` }; }
    try { nonces = nonces.map((h) => fromHex(String(h))); sessions = Number(sessions); }
    catch (e) { return { ok: false, why: `the guardian's answer did not read: ${e.message}` }; }
  } else {
    const base = ['--data-dir', clientDir, 'dev', 'api'];
    const said = (r) => (r.err || r.out).trim().split('\n').pop().slice(0, 200);
    const admin = ['--module', mintModule, '--peer-id', String(peer), '--password', password];
    let whole = null;
    try {
      nonces = await readSpentPages(async (after) => {
        const r = await run(cli, [...base, 'blwp_spent_nonces_page', JSON.stringify({ after, limit: pageNonces }), ...admin], env);
        if (!r.ok) throw new Error(said(r));
        return valueOf(r.out);
      });
    } catch (e) {
      if (!unknownMethod(e.message)) return { ok: false, why: `the guardian did not answer its spent nonces: ${String(e.message).slice(0, 200)}` };
      whole = await run(cli, [...base, 'blwp_spent_nonces', 'null', ...admin], env);   // a guardian without the pages
      if (!whole.ok) return { ok: false, why: `the guardian did not answer its spent nonces: ${said(whole)}` };
    }
    const c = await run(cli, [...base, 'session_count', 'null', '--peer-id', String(peer)], env);
    if (!c.ok) return { ok: false, why: `the guardian did not answer its session count: ${(c.err || c.out).trim().split('\n').pop().slice(0, 200)}` };
    try { nonces = (whole ? valueOf(whole.out) : nonces).map((h) => fromHex(String(h))); sessions = Number(valueOf(c.out)); }
    catch (e) { return { ok: false, why: `the guardian's answer did not read: ${e.message}` }; }
  }
  if (nonces.some((x) => x.length !== 33)) return { ok: false, why: 'a nonce the guardian named is not 33 bytes' };
  if (!Number.isInteger(sessions) || sessions < 1) return { ok: false, why: 'the guardian has finished no session' };
  // AS OF THE LAST SESSION IT HOLDS: the session count names the next one, so the last finished is one less
  const s = signSpentSet({ federationId: fromHex(federationId), session: sessions - 1, nonces, signer: schnorr.getPublicKey(nodeSecret) },
    (m) => schnorr.sign(m, nodeSecret));
  return { ok: true, session: s.session, nonces: s.nonces.length, copy: { spentSet: toHex(encodeSpentSet(s)), signature: toHex(s.signature) } };
}

/** Posts a copy to every seat (bases) - answers [{ seat, ok, why }]. */
export async function publishSpentSet(copy, seats, { fetcher = fetch } = {}) {
  return Promise.all((seats || []).map(async (u) => {
    try {
      const r = await fetcher(`${String(u).replace(/(?<!\/)\/+$/, '')}/liquidations/spent-set`, { method: 'POST', body: JSON.stringify(copy), signal: AbortSignal.timeout(20000) });
      return { seat: u, ok: r.ok, why: r.ok ? null : (await textHead(r)).slice(0, 160) };   // kanban #3012: never the whole refusal
    } catch (e) { return { seat: u, ok: false, why: e.message }; }
  }));
}
