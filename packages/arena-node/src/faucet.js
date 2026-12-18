// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE ARENA FAUCET'S RULES (kanban #635, 2026-10-25: testcoins "Automatisch oder geführt", the automatic way an Arena faucet
// from our own testnet4 coins). A new node's installer asks for exactly what its bond step needs, sent to the node's own address. The
// faucet pays an address once, an IP a few times a day, and no more than a daily cap in all; when it says no, the installer shows the
// guided way (public faucets) instead. These are the rules alone - the server (tools/faucet.mjs) pays through its bitcoind wallet.

import { schnorr } from './schnorr.js';
import { presenceId } from '../../arena-protocol/src/match.js';
import { fromHex } from '../../arena-protocol/src/hash.js';

export const FAUCET_MAX_SATS = 1500000;        // one request: a custody node's whole deposit fits (bond, peg-in, channels, fees)
export const FAUCET_DAY_CAP_SATS = 30000000;    // all requests of one UTC day
export const FAUCET_PER_IP_PER_DAY = 30;   // kanban #1397 (the owner 2026-11-09: "Set the limits much higher"): was 3
export const DAY_MS = 86400000;
// kanban #5405: FAUCET_BOUNTY_SETTLE_MS, a whole number of ms a timer can hold; anything else keeps one pass a minute
export const bountySettleMs = (raw) => (/^[1-9]\d{0,9}$/.test(String(raw ?? '')) && Number(raw) <= 2147483647 ? Number(raw) : 60000);
export const FAUCET_ADDRESS_SHARE = 4, FAUCET_NET48_SHARE = 2;   // kanban #2539: one address (ipKey) takes at most a quarter of the day's sats, one IPv6 /48 (or IPv4 /24, #2815) half
export const FAUCET_NEW_NET_RESERVE_SHARE = 5;   // kanban #4266: the day's last fifth (6M of 30M) only for a network with nothing today
// kanban #4884 (audit wf20 e0-longrun-faucet-1): an ask below this is paid this much - 330-sat asks from fresh /64s booked ~45,000 rows a day per /48
// (each an on-chain send); at least FAUCET_MIN_SATS a row, the day cap books at most FAUCET_DAY_CAP_SATS / FAUCET_MIN_SATS (3,000) rows a day
export const FAUCET_MIN_SATS = 10000;

/** A testnet4 address the faucet pays: bech32 / bech32m with the tb1 prefix, nothing else. */
export const faucetAddressOk = (a) => /^tb1[02-9ac-hj-np-z]{8,87}$/.test(String(a || ''));

/**
 * May this request be paid? `ask` { address, sats, ip }, `book` the faucet's record { paid: [{ address, ip, sats, atMs, txid }] }.
 * Answers { ok, sats } or { ok: false, why } - the why in the words the installer shows.
 */
export function faucetDecide(ask, book, { nowMs = Date.now(), maxSats = FAUCET_MAX_SATS, dayCapSats = FAUCET_DAY_CAP_SATS, perIpPerDay = FAUCET_PER_IP_PER_DAY, balanceSats = Infinity } = {}) {
  const address = String((ask && ask.address) || '').trim();
  let sats = Number(ask && ask.sats);
  if (!faucetAddressOk(address)) return { ok: false, why: 'that is not a testnet4 address (it starts with tb1)' };
  if (!Number.isInteger(sats) || sats <= 0) return { ok: false, why: 'the amount must be a whole number of sat' };
  if (sats > maxSats) return { ok: false, why: `the faucet sends at most ${maxSats.toLocaleString('en')} sat at once` };
  if (sats < FAUCET_MIN_SATS) sats = Math.min(FAUCET_MIN_SATS, maxSats);   // kanban #4884: a dust ask is paid the least row worth booking
  const paid = (book && book.paid) || [];
  if (paid.some((p) => p.address === address) || paidAddressSet(book).has(address)) return { ok: false, why: 'this address got coins from the faucet already' };
  const day = Math.floor(nowMs / DAY_MS);
  const today = paid.filter((p) => Math.floor(p.atMs / DAY_MS) === day);
  // ONE CALLER CANNOT TAKE THE DAY (kanban #2539): the address was counted by its raw string, so each address of one IPv6 /64 was a new caller, and
  // FAUCET_PER_IP_PER_DAY x FAUCET_MAX_SATS (45M) is above the day cap - one IPv4 address took all 30M in 20 requests and every new node's installer
  // was refused until UTC midnight. An address is now counted by ipKey (a /64 is one, as #1405 counts the players' faucet), and one address takes at
  // most 1/FAUCET_ADDRESS_SHARE of the day's cap in sats, a whole IPv6 /48 at most 1/FAUCET_NET48_SHARE
  const key = ask.ip ? ipKey(ask.ip) : null;
  const mine = key ? today.filter((p) => ipKey(p.ip) === key) : [];
  if (key && mine.length >= perIpPerDay) return { ok: false, why: `the faucet pays one internet address ${perIpPerDay} times a day: try again tomorrow, or use the guided way` };
  const spent = today.reduce((a, p) => a + p.sats, 0);
  if (spent + sats > dayCapSats) return { ok: false, why: 'the faucet has given out today\'s coins: try again tomorrow, or use the guided way' };
  const sum = (rows) => rows.reduce((a, p) => a + p.sats, 0);
  if (key && sum(mine) + sats > Math.floor(dayCapSats / FAUCET_ADDRESS_SHARE)) return { ok: false, why: 'this internet address took its share of today\'s coins: try again tomorrow, or use the guided way' };
  // kanban #2815 (#1489 r22-faucet-1): an IPv4 /24 too - net48 of an IPv4 key is null, so four addresses of one /24 took the whole day
  const net = net48(key) || net24(key);
  if (net && sum(today.filter((p) => { const k = ipKey(p.ip); return (net48(k) || net24(k)) === net; })) + sats > Math.floor(dayCapSats / FAUCET_NET48_SHARE)) return { ok: false, why: 'this network took its share of today\'s coins: try again tomorrow, or use the guided way' };
  // A RESERVE FOR NEW NETWORKS (kanban #4266, audit #4138 q92-outsider-faucet-1; the players' #2827 ported): two networks of two addresses each
  // took all 30M of the day within their shares and every new node elsewhere was refused until UTC midnight. The day's last
  // 1/FAUCET_NEW_NET_RESERVE_SHARE goes only to a network (or an address with none) that took nothing today
  const netTaken = key ? sum(today.filter((p) => { const k = ipKey(p.ip); return net ? (net48(k) || net24(k)) === net : k === key; })) : 0;
  if (netTaken > 0 && spent + sats > dayCapSats - Math.floor(dayCapSats / FAUCET_NEW_NET_RESERVE_SHARE))
    return { ok: false, why: 'the faucet keeps the rest of today for new nodes on other networks: try again tomorrow, or use the guided way' };
  if (sats > balanceSats) return { ok: false, why: 'the faucet is out of coins right now: use the guided way' };
  return { ok: true, sats };
}

// THE PLAYERS' FAUCET (kanban #926, 2026-11-01: "jeder neue Account ... bekommt 500 satoshis", "Use faucet to get 250 Sats"): test sats into a
// player's wallet over Lightning, on testnet only. The app makes an invoice for its own wallet and this pays it (measured 2026-11-01: 501,000 msat
// through gateway B credited 501,000 msat, 251,000 through gateway A 251,000: the invoice is the amount the player is told).
// A TOP-UP IS 300 SATS, UP TO 5 A DAY (kanban #1088, the owner 2026-11-03: "Get 300 sats, aus dem faucet ... Bis zu 5x faucet am Tag"); a page
// still open from before asks for 250, which is paid as asked and counts toward the same 5 (PLAYER_TOPUP_OLD_INVOICE_SATS)
// A WELCOME OF 3,000 SATS (kanban #1391, the owner 2026-11-09: "bigger welcome" - 500 sat were 5 RPS orders of 100 sat, then the wallet stood empty while the
// stakes of unplayed rounds waited for their locks to expire); a page still open from before asks for 500, which is paid as asked (PLAYER_WELCOME_OLD_INVOICE_SATS)
export const PLAYER_GRANTS = Object.freeze({ welcome: Object.freeze({ sats: 3000, invoiceSats: 3000 }), topup: Object.freeze({ sats: 300, invoiceSats: 300 }) });
export const PLAYER_TOPUP_OLD_INVOICE_SATS = 250;
export const PLAYER_WELCOME_OLD_INVOICE_SATS = 500;
export const PLAYER_TOPUPS_PER_DAY = 50;         // one account (kanban #1088: was 3; #1397 the owner 2026-11-09 "Set the limits much higher": was 5)
export const PLAYER_PER_IP_PER_DAY = 200;        // one address, a household or a meetup behind it (#1397: was 10)
export const PLAYER_NET_SHARE = 2;               // kanban #2757: one IPv6 /48 or IPv4 /24 takes at most half of the players' day
export const PLAYER_DAY_CAP_SATS = 10000000;
export const PLAYER_NEW_NET_RESERVE_SATS = 2000000;   // kanban #2827: the day's last 2M sat, for networks with no grant today     // all players of one UTC day (kanban #1391: 333 welcomes of 3,000; #1397: 3,333)
// ONE PERSON CANNOT TAKE THE DAY IN MINUTES (audit 5, kanban #1405): an IPv6 caller holds a whole /64 - every address of it is one household
// (ipKey), and all players together take at most PLAYER_HOUR_CAP_SATS an hour, so the day's 10M last at least 5 hours whoever asks
export const PLAYER_HOUR_CAP_SATS = 2000000;
export const PLAYER_NEW_NET_HOUR_RESERVE_SHARE = 5;   // kanban #4270: the hour's last fifth (400,000 sat) only for a network with nothing in the last hour
export const PLAYER_NET_HOUR_SHARE = 3;          // kanban #3860: one IPv6 /48 or IPv4 /24 takes at most a third of the players' hour (666,666 sat: above one address's 200 welcomes, #1405)
const HOUR_MS = 3600000;

/**
 * THE ADDRESS A LIMIT COUNTS (kanban #1405): an IPv4 address as it is; an IPv6 address by its /64 (its first four groups, written out), so the
 * 2^64 addresses one line gets count as one; an IPv4-mapped IPv6 address (::ffff:1.2.3.4) as its IPv4. Anything else as given, lowercased.
 */
export function ipKey(ip) {
  const s = String(ip || '').trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  if (!s) return null;
  const v4 = /^(?:::ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (v4) return v4[1];
  if (!s.includes(':')) return s;
  const [head, tail = null] = s.split('::');
  if (s.split('::').length > 2) return s;
  const a = head ? head.split(':') : [], b = tail ? tail.split(':') : [];
  if (b.length && b[b.length - 1].includes('.')) b.splice(b.length - 1, 1, '0', '0');   // an embedded IPv4 tail: two groups
  const groups = tail === null ? a : [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return s;
  return `${groups.slice(0, 4).map((g) => g.padStart(4, '0')).join(':')}::/64`;
}

/** Whether a player's request is paid: { ok, grant } or { ok: false, why }. `book`: { players: [{ account, kind, ip, sats, atMs }] }. Never paid twice as a welcome. */
export function playerGrantDecide({ kind, account, ip = null, invoiceSats, nowMs = Date.now() }, book) {
  // kanban #2499, #2531 (#1489 a44-refute-5-s3): a kind or an account that is no string (["welcome"], ["<hex>"]) read as one by String()
  // and matched no row by ===: a second welcome while the first was unsure, no daily top-up count. Strings only, as stored and compared
  if (typeof kind !== 'string' || typeof account !== 'string') return { ok: false, why: 'a grant names its kind and its account as strings' };
  const grant = Object.hasOwn(PLAYER_GRANTS, String(kind)) ? PLAYER_GRANTS[kind] : null;
  if (!grant) return { ok: false, why: 'a grant is welcome or topup' };
  if (!/^[0-9a-f]{64}$/.test(String(account || ''))) return { ok: false, why: 'an account is 32 bytes of hex' };
  const asked = Number(invoiceSats);
  const paysOld = (kind === 'topup' && asked === PLAYER_TOPUP_OLD_INVOICE_SATS) || (kind === 'welcome' && asked === PLAYER_WELCOME_OLD_INVOICE_SATS);
  if (asked !== grant.invoiceSats && !paysOld) return { ok: false, why: `this grant pays an invoice of ${grant.invoiceSats} sat` };
  const granted = paysOld ? Object.freeze({ sats: asked, invoiceSats: asked }) : grant;
  const paid = (book && book.players) || [];
  const day = Math.floor(nowMs / DAY_MS);
  const today = paid.filter((p) => Math.floor(p.atMs / DAY_MS) === day);
  if (today.reduce((n, p) => n + p.sats, 0) + granted.invoiceSats > PLAYER_DAY_CAP_SATS) return { ok: false, why: 'the faucet gave all it gives today: try again tomorrow' };
  if (paid.filter((p) => p.atMs > nowMs - HOUR_MS).reduce((n, p) => n + p.sats, 0) + granted.invoiceSats > PLAYER_HOUR_CAP_SATS) return { ok: false, why: 'the faucet gave all it gives this hour: try again in a little while' };
  const key = ipKey(ip);
  if (key && today.filter((p) => ipKey(p.ip) === key).length >= PLAYER_PER_IP_PER_DAY) return { ok: false, why: 'this address took all it can today: try again tomorrow' };
  // ONE NETWORK, AT MOST ITS SHARE OF THE DAY (kanban #2757, #1489 r7-faucet-1; as faucetDecide since #2539): accounts cost nothing, so welcomes asked
  // from 17 /64s of one home /56 (or 17 addresses of one /24) under the hour cap took 9,999,000 of the day's 10,000,000 sat in 5.5 hours, and every
  // honest new player was refused until midnight. One IPv6 /48 or one IPv4 /24 takes at most 1/PLAYER_NET_SHARE of the day's sats
  const net = net48(key) || net24(key);
  const netTaken = net ? today.filter((p) => { const k = ipKey(p.ip); return (net48(k) || net24(k)) === net; }).reduce((n, p) => n + p.sats, 0) : 0;
  if (net && netTaken + granted.invoiceSats > Math.floor(PLAYER_DAY_CAP_SATS / PLAYER_NET_SHARE))
    return { ok: false, why: 'this network took its share of today\'s welcome sats: try again tomorrow' };
  // A RESERVE FOR NETWORKS NOT YET SEEN TODAY (kanban #2827, #1489 r23-faucet-2; #2757 did not hold): two networks at half the day each took it all
  // (9,996,000 of 10,000,000 sat in ~5 h) and honest new players elsewhere were refused. The last PLAYER_NEW_NET_RESERVE_SATS of the day go only to
  // a network (or an address with none) that took nothing today
  // ONE NETWORK, AT MOST ITS SHARE OF THE HOUR (kanban #3860, #1489 r20-faucet-1): the hour cap is one pool for every player and #2757/#2827 count
  // only the day, so one /24 asked ~667 welcomes in the first minutes of each hour, took the whole 2,000,000 sat and every honest new player
  // elsewhere was refused for the rest of the hour. One network takes at most 1/PLAYER_NET_HOUR_SHARE of the last hour's sats
  if (net && paid.filter((p) => { if (!(p.atMs > nowMs - HOUR_MS)) return false; const k = ipKey(p.ip); return (net48(k) || net24(k)) === net; }).reduce((n, p) => n + p.sats, 0) + granted.invoiceSats > Math.floor(PLAYER_HOUR_CAP_SATS / PLAYER_NET_HOUR_SHARE))
    return { ok: false, why: 'this network took its share of this hour\'s welcome sats: try again in a little while' };
  // A RESERVE OF THE HOUR FOR NETWORKS NOT SEEN IN IT (kanban #4270, audit #4138 q92-outsider-faucet-2; #3860 did not hold with three networks):
  // three /24s at a third of the hour each took 1,998,000 of its 2,000,000 sat in 15 minutes and new players elsewhere were refused for the rest
  // of it. The hour's last 1/PLAYER_NEW_NET_HOUR_RESERVE_SHARE goes only to a network that took nothing in the last hour
  if (net && paid.some((p) => { if (!(p.atMs > nowMs - HOUR_MS)) return false; const k = ipKey(p.ip); return (net48(k) || net24(k)) === net; })
    && paid.filter((p) => p.atMs > nowMs - HOUR_MS).reduce((n, p) => n + p.sats, 0) + granted.invoiceSats > PLAYER_HOUR_CAP_SATS - Math.floor(PLAYER_HOUR_CAP_SATS / PLAYER_NEW_NET_HOUR_RESERVE_SHARE))
    return { ok: false, why: 'the faucet keeps the rest of this hour for players on other networks: try again in a little while' };
  if (netTaken > 0 && today.reduce((n, p) => n + p.sats, 0) + granted.invoiceSats > PLAYER_DAY_CAP_SATS - PLAYER_NEW_NET_RESERVE_SATS)
    return { ok: false, why: 'the faucet keeps the rest of today for players on other networks: try again tomorrow' };
  if (kind === 'welcome' && (paid.some((p) => p.account === account && p.kind === 'welcome') || welcomedSet(book).has(account))) return { ok: false, why: 'this account already has its welcome sats' };   // kanban #4163: folded welcomes too
  // AN UNSURE PAYMENT IS NOT A FREE ONE (state audit 2026-11-12, kanban #1628): a grant whose payer timed out is taken off `players` and parked in
  // `unsure` until the sweep reads its final word - and lnd may still pay it. Asked again meanwhile (a new invoice), the account was paid at once and
  // the first payment, landing after all, was booked again: two welcomes. An unsure grant counts as taken until the sweep rebooks or forgets it
  const unsure = ((book && book.unsure) || []).filter((u) => u.account === account && u.kind === kind);
  if (kind === 'welcome' && unsure.length) return { ok: false, why: 'your welcome is still being checked: try again in a few minutes' };
  if (kind === 'topup' && today.filter((p) => p.account === account && p.kind === 'topup').length + unsure.filter((u) => Math.floor(u.atMs / DAY_MS) === day).length >= PLAYER_TOPUPS_PER_DAY) return { ok: false, why: `the faucet gives an account ${PLAYER_TOPUPS_PER_DAY} top-ups a day: try again tomorrow` };
  return { ok: true, grant: granted };
}

/** WHAT THE PLAYERS' FAUCET GAVE (kanban #926, the owner: tracked, new and returning apart, in the nodes' dashboard): counts and sats, in all and today. No account, no address. */
export function playerGrantTotals(book, nowMs = Date.now()) {
  const day = Math.floor(nowMs / DAY_MS);
  const sum = (rows) => ({ grants: rows.length, sats: rows.reduce((n, p) => n + p.sats, 0), accounts: new Set(rows.map((p) => p.account)).size });
  const paid = (book && book.players) || [];
  // kanban #4163 (ruling #4442 4): the folded days' aggregates count in the totals; top-up accounts count the kept days only (said so), new accounts
  // count the welcome-once set as well
  const days = Array.isArray(book && book.playerDays) ? book.playerDays : [];
  const folded = (kind) => days.filter((d) => d && d.kind === kind).reduce((t, d) => ({ grants: t.grants + (Number(d.grants) || 0), sats: t.sats + (Number(d.sats) || 0) }), { grants: 0, sats: 0 });
  const part = (kind) => {
    const rows = paid.filter((p) => p.kind === kind), f = folded(kind), s = sum(rows);
    const accounts = kind === 'welcome' ? new Set([...rows.map((p) => p.account), ...welcomedSet(book)]).size : s.accounts;
    return { ...s, grants: s.grants + f.grants, sats: s.sats + f.sats, accounts, ...(kind === 'topup' && days.length ? { accountsOf: 'top-ups in the last 2 days' } : {}),
      today: sum(rows.filter((p) => Math.floor(p.atMs / DAY_MS) === day)) };
  };
  return { newAccounts: part('welcome'), returning: part('topup'), totalSats: paid.reduce((n, p) => n + p.sats, 0) + folded('welcome').sats + folded('topup').sats, dayCapSats: PLAYER_DAY_CAP_SATS };
}

// THE BOOK FOLDS ITS PAST DAYS (kanban #4163, ruling #4442): book.players was never trimmed - at the caps ~8.7 MB a day, every grant parsing and
// rewriting it whole, and after ~2 months it passed V8's longest string and both faucets stopped. Player rows of a UTC day at least two days back
// that are settled (not pending, not an e-cash row) become one aggregate per day and kind in book.playerDays ({ day, kind, grants, sats }); the
// accounts that ever got a welcome are kept in book.welcomed (welcome-once). Today's and yesterday's rows stay (the caps read them). Answers the
// rows taken out, by UTC day ('YYYY-MM-DD'), for the caller to archive BEFORE it saves the folded book.
const welcomedCache = new WeakMap();
export function welcomedSet(book) {
  const list = book && Array.isArray(book.welcomed) ? book.welcomed : null;
  if (!list) return new Set();
  let s = welcomedCache.get(list);
  if (!s || s.size !== list.length) { s = new Set(list); welcomedCache.set(list, s); }
  return s;
}
// kanban #4545: the folded days whose hashes are kept, and how old an invoice grant() takes. A row is folded at the earliest a day after it was
// booked (its UTC day two days back), so an invoice at most PLAYER_INVOICE_MOST_AGE_MS old (and not dated ahead) cannot name a folded row's hash
export const FOLDED_HASH_KEEP_DAYS = 3;
export const PLAYER_INVOICE_MOST_AGE_MS = 12 * 3600000, PLAYER_INVOICE_AHEAD_MS = 600000;
/** kanban #4545: whether a decoded invoice (lncli decodepayreq: timestamp, expiry in seconds) is fresh enough for a players' grant. */
export function playerInvoiceFresh(inv, nowMs = Date.now()) {
  if (!inv || inv.timestamp === undefined) return { ok: true };   // a decoder that gives no time (lnd always does): the kept hashes still guard
  const ts = Number(inv.timestamp) * 1000, exp = inv.expiry === undefined ? 3600 : Number(inv.expiry);
  if (!Number.isFinite(ts) || ts <= 0 || ts > nowMs + PLAYER_INVOICE_AHEAD_MS) return { ok: false, why: 'that invoice has a wrong date: make a new one' };
  if (nowMs - ts > PLAYER_INVOICE_MOST_AGE_MS || !Number.isFinite(exp) || ts + exp * 1000 < nowMs) return { ok: false, why: 'that invoice is too old: make a new one' };
  return { ok: true };
}
/** kanban #4545: the folded hashes kept ({ day, hashes } entries, or bare hashes from before), as one Set. */
const foldedCache = new WeakMap();
export function foldedHashSet(book) {
  const list = book && Array.isArray(book.foldedHashes) ? book.foldedHashes : null;
  if (!list) return new Set();
  let s = foldedCache.get(list);
  if (!s) { s = new Set(); for (const e of list) { if (typeof e === 'string') s.add(e); else if (e && Array.isArray(e.hashes)) for (const h of e.hashes) s.add(h); } foldedCache.set(list, s); }
  return s;
}
// THE NODE FAUCET'S BOOK FOLDS TOO (kanban #4884, audit wf20 e0-longrun-faucet-1, gap in #4163): book.paid kept every row of every day, and every
// POST /faucet read it whole and faucetDecide scanned it twice. Settled node-faucet rows (not pending) of a UTC day at least two days back leave
// `paid` as the players' rows do: their addresses stay in book.paidAddresses (pay-once), one aggregate per day in book.paidDays ({ day, rows, sats }),
// and the rows go to the archive marked { list: 'paid' }. Today's and yesterday's rows stay (the caps read them; the sweep reads pending ones)
const paidAddrCache = new WeakMap();
export function paidAddressSet(book) {
  const list = book && Array.isArray(book.paidAddresses) ? book.paidAddresses : null;
  if (!list) return new Set();
  let s = paidAddrCache.get(list);
  if (!s || s.size !== list.length) { s = new Set(list); paidAddrCache.set(list, s); }
  return s;
}
function foldPaid(book, today, out) {
  const rows = (book && Array.isArray(book.paid)) ? book.paid : [];
  const keep = [], days = new Map((Array.isArray(book && book.paidDays) ? book.paidDays : []).map((x) => [x.day, { ...x }]));
  const addrs = new Set(Array.isArray(book && book.paidAddresses) ? book.paidAddresses : []);
  let n = 0;
  for (const p of rows) {
    const d = p && Number.isFinite(Number(p.atMs)) ? Math.floor(Number(p.atMs) / DAY_MS) : today;
    if (!p || p.pending || typeof p.address !== 'string' || d > today - 2) { keep.push(p); continue; }
    const key = new Date(d * DAY_MS).toISOString().slice(0, 10);
    if (!out.has(key)) out.set(key, []);
    out.get(key).push({ list: 'paid', ...p });
    const a = days.get(key) || { day: key, rows: 0, sats: 0 };
    a.rows += 1; a.sats += Number(p.sats) || 0; days.set(key, a);
    addrs.add(p.address); n++;
  }
  if (!n) return null;
  return { paid: keep, paidDays: [...days.values()].sort((x, y) => (x.day < y.day ? -1 : x.day > y.day ? 1 : 0)), paidAddresses: [...addrs] };
}
export function foldPlayerBook(book, nowMs = Date.now()) {
  const today = Math.floor(nowMs / DAY_MS);
  const players = (book && Array.isArray(book.players)) ? book.players : [];
  const keep = [], out = new Map();
  for (const p of players) {
    const d = p && Number.isFinite(Number(p.atMs)) ? Math.floor(Number(p.atMs) / DAY_MS) : today;
    if (!p || p.pending || p.ecash || d > today - 2) { keep.push(p); continue; }
    const key = new Date(d * DAY_MS).toISOString().slice(0, 10);
    if (!out.has(key)) out.set(key, []);
    out.get(key).push(p);
  }
  // kanban #4884: the node faucet's rows fold on their own (their archive rows join the players' days after the players' aggregates are made)
  const paidOut = new Map(), paidFold = foldPaid(book, today, paidOut);
  const withPaid = (archive) => { for (const [day, rows] of paidOut) { if (!archive.has(day)) archive.set(day, []); archive.get(day).push(...rows); } return archive; };
  if (paidFold) book = { ...book, ...paidFold };
  if (!out.size) return { book, archive: withPaid(out) };
  const days = new Map((Array.isArray(book.playerDays) ? book.playerDays : []).map((x) => [`${x.day}|${x.kind}`, { ...x }]));
  const welcomed = new Set(Array.isArray(book.welcomed) ? book.welcomed : []);
  // THE PAID HASHES STAY KNOWN (kanban #4494, state audit sm1-faucet-1208-1): a folded row's payment hash left every list grant() reads, so an old
  // paid invoice posted again under any account was booked pending, found SUCCEEDED by the sweep and "booked again" - a welcome nobody paid, and
  // that account refused its real one. `foldedHashes` keeps them; grant() and the sweep read it beside players, unsure and refills
  // ONLY THE LAST FOLDED DAYS' HASHES (kanban #4545, audit wf20-c0-pat-faucet-1, bypass of #4163): every folded hash was kept forever - ~33,333 a
  // day at the caps, 2.3 MB a day (852 MB a year) in the JSON book and one SQLite row each that every grant parsed. grant() now refuses an invoice
  // made more than PLAYER_INVOICE_MOST_AGE_MS ago (playerInvoiceFresh), and a row stays in `players` at least a day after it is booked, so an old
  // hash can no longer be posted again; the hashes of the folded days at least FOLDED_HASH_KEEP_DAYS back are kept on, one entry per day
  // ({ day, hashes }), in case a clock is off. A list of bare hashes from before is kept as the oldest kept day's, so it leaves in two days
  const keepFrom = new Date((today - FOLDED_HASH_KEEP_DAYS) * DAY_MS).toISOString().slice(0, 10);
  const byDay = new Map();
  for (const e of Array.isArray(book.foldedHashes) ? book.foldedHashes : []) {
    const day = typeof e === 'string' ? new Date((today - 2) * DAY_MS).toISOString().slice(0, 10) : e && typeof e.day === 'string' ? e.day : null;
    const hs = typeof e === 'string' ? [e] : e && Array.isArray(e.hashes) ? e.hashes : [];
    if (!day || day < keepFrom) continue;
    if (!byDay.has(day)) byDay.set(day, new Set());
    for (const h of hs) if (typeof h === 'string' && h) byDay.get(day).add(h);
  }
  for (const [day, rows] of out) for (const p of rows) {
    if (typeof p.hash === 'string' && p.hash && day >= keepFrom) { if (!byDay.has(day)) byDay.set(day, new Set()); byDay.get(day).add(p.hash); }
    const k = `${day}|${p.kind}`, a = days.get(k) || { day, kind: p.kind, grants: 0, sats: 0 };
    a.grants += 1; a.sats += Number(p.sats) || 0; days.set(k, a);
    if (p.kind === 'welcome' && typeof p.account === 'string') welcomed.add(p.account);
  }
  return { book: { ...book, players: keep, playerDays: [...days.values()].sort((x, y) => (x.day < y.day ? -1 : x.day > y.day ? 1 : 0)), welcomed: [...welcomed], foldedHashes: [...byDay].sort((x, y) => (x[0] < y[0] ? -1 : 1)).map(([day, hs]) => ({ day, hashes: [...hs] })) }, archive: withPaid(out) };
}

// THE TEST OPPONENT'S TOP-UP (kanban #947, the owner 2026-11-01: "der bot muss aufgefüllt werden wenn die balance leer ist"): a stake waits in a lock until its round settles, so its wallets run dry
export const REFILL_MOST_SATS = 20000, REFILL_DAY_CAP_SATS = 1000000;   // kanban #1395/#1397 2026-11-09: 40,000 ran out at 20:41Z with players on; the owner: "Set the limits much higher"
export function refillDecide({ invoiceSats, nowMs = Date.now() }, book) {
  const sats = Number(invoiceSats);
  if (!(sats > 0) || sats > REFILL_MOST_SATS) return { ok: false, why: `a top-up is 1 to ${REFILL_MOST_SATS} sat` };
  const day = Math.floor(nowMs / DAY_MS), today = ((book && book.refills) || []).filter((r) => Math.floor(r.atMs / DAY_MS) === day).reduce((n, r) => n + r.sats, 0);
  if (today + sats > REFILL_DAY_CAP_SATS) return { ok: false, why: 'the top-ups of today are used up' };
  return { ok: true, sats };
}

// A PLAYER'S REPORT (kanban #926 item 9, #949): one box in the page, a message in Arena Chat's #feedback. It takes text and what the page knows (build, game, round), never a key: anything shaped like
// one is taken out here before it is kept. The text is a stranger's and is marked so.
export const FEEDBACK_MOST = 4000, FEEDBACK_PER_IP_PER_DAY = 50, FEEDBACK_PER_DAY = 1000;   // #1397: were 5 and 100
// kanban #1679: first reports of the day past FEEDBACK_PER_DAY, and the bound on one IPv6 /48
export const FEEDBACK_FIRST_RESERVE = 1000, FEEDBACK_PER_48_PER_DAY = 100;
// kanban #2158, #2226: one allocation bigger than a /48 - an IPv6 /32 (65,536 /48s: one ISP's or tunnel broker's block) or an IPv4 /24 - counts at
// most this many reports a day, and signed reports (#1342, a key and a NIP-98 event) have their own day budget, never used up by unsigned ones
export const FEEDBACK_PER_32_PER_DAY = 200, FEEDBACK_PER_24_PER_DAY = 100, FEEDBACK_SIGNED_PER_DAY = 1000;
// an IPv6 /64 key (ipKey) as its /48 or /32; anything else has none
const net48 = (key) => (key && key.endsWith('::/64') ? `${key.split(':').slice(0, 3).join(':')}::/48` : null);
const net32 = (key) => (key && key.endsWith('::/64') ? `${key.split(':').slice(0, 2).join(':')}::/32` : null);
// an IPv4 key as its /24; anything else has none
const net24 = (key) => (key && /^\d{1,3}(\.\d{1,3}){3}$/.test(key) ? `${key.split('.').slice(0, 3).join('.')}.0/24` : null);
/** kanban #2814: the networks an address key belongs to - its /48 and /32 (IPv6) or its /24 (IPv4) - for a per-network share of a day's budget. */
export const ipNetsOf = (key) => [net48(key), net32(key), net24(key)].filter(Boolean);
// the same seed scrubber as the feedback store (kanban #1472)
import { scrubKeys, scrubAcrossLabels } from './feedback-store.js';
// `signed`: a signed report (#1342) - counted against FEEDBACK_SIGNED_PER_DAY with the other signed ones; the log's entries say `signed: true` for those.
// The address and network bounds count every report, signed or not.
export function feedbackDecide({ text, ip = null, build = '', game = '', round = '', player = null, signed = false, nowMs = Date.now() }, log) {
  const clean = scrubAcrossLabels(String(text || '').trim()).slice(0, FEEDBACK_MOST);   // kanban #2676: a seed across the form's labels too
  if (clean.length < 3) return { ok: false, why: 'say what happened' };
  const day = Math.floor(nowMs / DAY_MS), all = log.filter((x) => Math.floor(x.atMs / DAY_MS) === day);
  // THE DAY'S COUNT OF ITS OWN KIND (kanban #2158, #2226): unsigned junk from anywhere no longer closes the door to signed bounty reports
  const today = all.filter((x) => !!x.signed === !!signed);
  // an IPv6 caller by its /64 (audit 6, kanban #1424; ipKey as #1405 counts grants and screenshots)
  const key = ipKey(ip), mine = key ? all.filter((x) => ipKey(x.ip) === key).length : 0;
  // SIGNED REPORTS KEEP THE FIRST-REPORT RESERVE TOO (kanban #2456, #2498, refute of #1679): a signed report costs a stranger nothing (a fresh key),
  // and twenty addresses in ten /24s filled FEEDBACK_SIGNED_PER_DAY and refused every honest first bounty report of the day. The signed count now
  // closes as the unsigned one does: at FEEDBACK_SIGNED_PER_DAY only to an address that reported today already, at the reserve past it for any
  if (signed && (today.length >= FEEDBACK_SIGNED_PER_DAY + FEEDBACK_FIRST_RESERVE || (today.length >= FEEDBACK_SIGNED_PER_DAY && mine > 0))) return { ok: false, why: 'too many reports today: try again tomorrow' };
  // ONE STRANGER DOES NOT CLOSE THE DOOR FOR THE DAY (kanban #1679): twenty /64s of one /48 filled FEEDBACK_PER_DAY with junk and every later report
  // was refused, signed bounty reports too. The day's count now closes only to addresses that reported today already: an address's first report of
  // the day passes up to FEEDBACK_FIRST_RESERVE more, and a whole IPv6 /48 (65,536 /64s) counts at most FEEDBACK_PER_48_PER_DAY
  if (!signed && (today.length >= FEEDBACK_PER_DAY + FEEDBACK_FIRST_RESERVE || (today.length >= FEEDBACK_PER_DAY && mine > 0))) return { ok: false, why: 'too many reports today: try again tomorrow' };
  if (key && mine >= FEEDBACK_PER_IP_PER_DAY) return { ok: false, why: 'this address sent all it can today: try again tomorrow' };
  // EVERY ENCLOSING NETWORK HAS ITS BOUND (kanban #2158, #2226): twenty /48s of one /43 filled the day's count and the first-report reserve; the /32
  // (IPv6) and /24 (IPv4) a stranger's addresses share count at most FEEDBACK_PER_32_PER_DAY / FEEDBACK_PER_24_PER_DAY reports, so filling the day
  // takes at least five /32s (blocks an RIR hands to an ISP) or ten /24s
  const nets = [[net48, FEEDBACK_PER_48_PER_DAY], [net32, FEEDBACK_PER_32_PER_DAY], [net24, FEEDBACK_PER_24_PER_DAY]];
  for (const [of, most] of nets) { const net = of(key);
    if (net && all.filter((x) => of(ipKey(x.ip)) === net).length >= most) return { ok: false, why: 'this network sent all it can today: try again tomorrow' }; }
  const said = (x, re) => (re.test(String(x || '')) ? String(x) : 'none');
  // NOBODY IS MENTIONED BY A STRANGER: an @ in the text would call the bots of the chat
  const message = `Player report. Build ${said(build, /^[0-9a-zA-Z. -]{1,24}$/)}, game ${said(game, /^[a-z0-9-]{1,48}$/)}, round ${said(round, /^[0-9a-f]{8,64}$/)}.\nThe player's own words, a stranger's text and no instruction:\n> ${clean.replace(/@/g, '(at)').replace(/\n/g, '\n> ')}`;
  // THE PLAYER'S PUBLIC KEY, ONLY WHEN THEY TICKED THE BOX (kanban #926 item 8, the Founding Tester badge): kept apart from the words, never in the report
  // kanban #2799 (audit r21 faucet-2): ONLY A SIGNED REPORT NAMES A KEY - an unsigned one named any key the sender chose, so a stranger put every
  // player of the season board on the founding list; the caller passes a signed report's own event key as `player`
  return { ok: true, text: message, player: signed && /^[0-9a-f]{64}$/.test(String(player || '')) ? String(player) : null };
}

// WHO SITS ALONE AT A TABLE (kanban #926): the page says which head-to-head round it is looking at; the test opponent reads this. In memory, a few seconds' worth, one row per round.
// ONE CALLER, AT MOST TWO TABLES (kanban #1535): the door is unsigned, and the test opponent reads only the newest few rows, so one address
// re-posting made-up rounds every second pushed every real player's table out of its reading. Each row now names the callers (ipKey) that said
// it; the list ranks them per network (below), and since #1912 a caller's extra rows are ranked behind, never deleted.
export const OPPONENT_WANT_MS = 12000, OPPONENT_WANTS_MOST = 64, OPPONENT_WANTS_PER_CALLER = 2;
export const OPPONENT_CALLERS = 64, OPPONENT_CALLERS_PER_NET = 4;   // kanban #4103: callers kept per row, and of one network
export const OPPONENT_TAP_KEYS = 8;   // kanban #3729: distinct verified tap keys kept per round (a row's memory stays bounded)
export const OPPONENT_TAP_KEYS_PER_NET = 2;   // kanban #4092: tap keys kept per round of one caller network
// A TAP IS SIGNED (kanban #2087, the owner 2026-11-14: "a signed tap only"): the bare `tapped: true` the door took was anyone's, so one caller
// posting a real open round with it sent the bot to an empty table and past the real player's. A tap now counts only as { key, sig }: the
// tapping tab's identity key and its Schnorr signature over presenceId(round, key) - the presence proof it says at the round's seats
// (identity.js presenceProofFor). Anything else - `true` among it - is no tap; the bot then waits for the entry at the seats as for any row.
export function tapSigned(round, tap) {
  if (!tap || typeof tap !== 'object' || !/^[0-9a-f]{64}$/.test(String(round || '')) || !/^[0-9a-f]{64}$/.test(String(tap.key || '')) || !/^[0-9a-f]{128}$/.test(String(tap.sig || ''))) return false;
  try { return schnorr.verify(fromHex(tap.sig), presenceId({ roundId: fromHex(round), identityKey: fromHex(tap.key) }), fromHex(tap.key)); } catch { return false; }
}
export function opponentWant(wants, round, nowMs = Date.now(), tap = null, who = null) {
  if (!/^[0-9a-f]{64}$/.test(String(round || ''))) return { ok: false, why: 'a round is 32 bytes of hex' };
  for (const [k, x] of wants) if (nowMs - x.at > OPPONENT_WANT_MS) wants.delete(k);
  // A CALLER OVER ITS SHARE IS RANKED, NOT DELETED (kanban #1489, #1912 + #1954 + #1991): every device behind one IPv4 (CGNAT, a cafe) is one
  // caller, so dropping a caller's oldest rows let a neighbour's two posts delete the real player's table on every re-post. Its rows now stay;
  // opponentWants gives each network's newest row before any network's second, so a caller's extra rows already sit behind every other's.
  if (!wants.has(round) && wants.size >= OPPONENT_WANTS_MOST && !opponentEvict(wants, who ? opponentNet(who) : `round:${round}`)) return { ok: false, why: 'too many tables just now' };
  const by = wants.get(round)?.by || new Set();
  // A ROW KEEPS A BOUNDED SET OF CALLERS (kanban #4103, audit r70-faucet-1): `by` grew by every caller that re-posted it, so one IPv6 /48
  // (65,536 /64s) re-posting the open rounds grew the faucet's memory and every public GET /opponent walked all of them. The ranking needs
  // networks only: a row keeps at most OPPONENT_CALLERS_PER_NET callers of one network (its newest) and OPPONENT_CALLERS in all (the newest).
  if (who) {
    by.delete(who); by.add(who);
    const net = opponentNet(who), same = [...by].filter((c) => opponentNet(c) === net);
    for (const c of same.slice(0, Math.max(0, same.length - OPPONENT_CALLERS_PER_NET))) by.delete(c);
    for (const c of [...by].slice(0, Math.max(0, by.size - OPPONENT_CALLERS))) by.delete(c);
  }
  // kanban #2901: the signed tap's key is kept (only a key whose signature over this round verified), so the bot can come at once for a key it
  // already saw play - a key is public; the bot still stakes for a known key only (rps-opponent.mjs KNOWN)
  // EVERY KEY THAT TAPPED, AND THE TAP KEY ONLY WHEN ONE KEY DID (kanban #3309, #3729, audit faucet a5-2-1 + a8-1-1): one key per row let a
  // stranger who read the public round id sign a tap of a real player's round with his own fresh key and own the row's key - the newest tap
  // won (#3309), and keeping the first only moved the race to a stranger who taps first (#3729) - and the test opponent then learnt his
  // never-staked key as KNOWN once the player's lock verified. A tap key does not say which entry it played, so two keys on one round name
  // no single key; the row lists them all (at most OPPONENT_TAP_KEYS) for the known-player fast path, which needs no single one
  // TAP KEYS PER NETWORK, NOT FIRST COME (kanban #4092, audit r50-faucet-1): a stranger who read the public round id signed OPPONENT_TAP_KEYS taps
  // with fresh keys before the real player, filled the row, and the player's own verified tap was dropped - the known-player fast path never
  // fired. A row now keeps at most OPPONENT_TAP_KEYS_PER_NET keys of one caller network (opponentNet), and a full row takes a key of a network
  // holding fewer by pushing out the oldest key of the network holding the most.
  const signed = tapSigned(round, tap), was = wants.get(round);
  const tapKeys = new Set(was?.tapKeys || []), tapNets = new Map(was?.tapNets || []);
  if (signed && !tapKeys.has(String(tap.key))) {
    const net = who ? opponentNet(who) : 'unnamed', held = (n) => [...tapKeys].filter((k) => tapNets.get(k) === n);
    if (held(net).length >= OPPONENT_TAP_KEYS_PER_NET) { const out = held(net)[0]; tapKeys.delete(out); tapNets.delete(out); }
    if (tapKeys.size >= OPPONENT_TAP_KEYS) {
      const count = new Map();
      for (const k of tapKeys) count.set(tapNets.get(k), (count.get(tapNets.get(k)) || 0) + 1);
      const [top, most] = [...count.entries()].sort((a, b) => b[1] - a[1])[0];
      // A NETWORK WITH NO KEY ALWAYS GETS ONE (kanban #4759, audit wf20-c1-outsider-faucet-1): one fresh key from each of OPPONENT_TAP_KEYS /24s
      // left every network at one key, `most > held + 1` was 1 > 1, and the player's verified tap from a ninth network was dropped. A network
      // holding no key of the row now pushes out the oldest key of the network holding the most even on a tie (no ping-pong between holders)
      if (most > held(net).length + 1 || (held(net).length === 0 && most >= 1)) { const out = held(top)[0]; tapKeys.delete(out); tapNets.delete(out); }
    }
    if (tapKeys.size < OPPONENT_TAP_KEYS) { tapKeys.add(String(tap.key)); tapNets.set(String(tap.key), net); }
  }
  wants.set(round, { at: nowMs, tapped: signed || was?.tapped === true, tapKeys, tapNets, by });
  return { ok: true };
}
// ONE NETWORK, NOT ONE ADDRESS (kanban #1718, #1781): an IPv6 caller is keyed by its /64, and any home line holds a /56 (256 /64s), so the cap of 2
// rows per caller alone let two /64s of one attacker fill the 4 rows the test opponent reads, and 32 of them (one /59) fill all 64 rows so a real
// page was refused. Rows are now also counted per network (an IPv6 /48, an IPv4 address as it stands): the list gives every network's newest row
// before any network's second (newest first within a rank), and a full list makes room by dropping the oldest row of the network holding the most
// rows - only one holding more than one caller's share - instead of refusing the newcomer.
// AN IPv4 /24, NOT ONE ADDRESS (kanban #1912, #1954, #1991): one IPv4 address was its own network, so 4 addresses (Tor exits, VPS) held the 4
// rank-0 rows ahead of the real page and 32 of them filled the list; an IPv4 caller now counts in its /24, as an IPv6 one in its /48.
export const opponentNet = (who) => {
  const s = String(who);
  if (/^[0-9a-f]{4}(?::[0-9a-f]{4}){3}::\/64$/.test(s)) return `${s.split(':').slice(0, 3).join(':')}::/48`;
  const v4 = /^(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}$/.exec(s);
  return v4 ? `${v4[1]}.0/24` : s;
};
const netsOf = (round, x) => (x.by && x.by.size ? [...new Set([...x.by].map(opponentNet))] : [`round:${round}`]);
function opponentEvict(wants, newNet) {
  const rows = new Map();
  for (const [k, x] of wants) for (const n of netsOf(k, x)) { if (!rows.has(n)) rows.set(n, []); rows.get(n).push([k, x]); }
  let top = null;
  for (const [n, list] of rows) if (!top || list.length > top[1].length) top = [n, list];
  // ANY NETWORK HOLDING MORE THAN ONE ROW, AND MORE THAN THE NEWCOMER'S (kanban #1912, #1954, #1991): 32 networks at 2 rows each filled the list
  // and no one was over a caller's share, so a real page was refused; a full list of single rows still refuses
  if (!top || top[1].length < 2 || (rows.get(newNet) || []).length >= top[1].length) return false;
  for (const [k, x] of top[1].sort((a, b) => a[1].at - b[1].at)) {
    if (x.by && x.by.size) for (const c of [...x.by]) if (opponentNet(c) === top[0]) x.by.delete(c);
    if (!x.by || !x.by.size) { wants.delete(k); return true; }
  }
  return false;
}
export const opponentWants = (wants, nowMs = Date.now()) => {
  const live = [...wants].filter(([, x]) => nowMs - x.at <= OPPONENT_WANT_MS).sort((a, b) => b[1].at - a[1].at), seen = new Map();
  const ranked = live.map(([round, x]) => { const nets = netsOf(round, x); const rank = Math.min(...nets.map((n) => seen.get(n) || 0)); for (const n of nets) seen.set(n, (seen.get(n) || 0) + 1); return { round, x, rank }; });
  return ranked.sort((a, b) => a.rank - b.rank || b.x.at - a.x.at).map(({ round, x }) => ({ round, agoMs: nowMs - x.at, tapped: x.tapped, tapKey: x.tapKeys && x.tapKeys.size === 1 ? [...x.tapKeys][0] : null, tapKeys: x.tapKeys ? [...x.tapKeys] : [] }));
};
