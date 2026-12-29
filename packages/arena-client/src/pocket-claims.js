// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE LOGIN PAGE CLAIMS ITS STAKES BACK BY ITSELF (kanban #4894 spec 14810 point 3 and 14814 point 7', kanban #4895 protocol 42). When a node
// that hosted the player's pockets is slashed for SERVED_FOREIGN_FILE, the affected players may claim their open pockets from its bond. No page promises that it pays (spec on kanban #7234). The login
// page - never the node's page - does it:
//   1. it reads the slashes the seats hold (GET /served-file-proofs: every proof with `slashed` true names a slashed node);
//   2. for each slashed node it makes its own claim key for that node (pocket.js pocketClaimSecret: one per seed and hoster) and asks the seats
//      for the tickets that name it (GET /pocket-tickets?claim=) - each seat signs its own again, so a threshold is assembled from the seats
//      alone, whatever the frame's partitioned storage still holds;
//   3. it posts one claim per ticket (POST /slash-claim): the signature of the ticket's player key - the claim key (ruling 16257/16263 on
//      #5092): the entry's round key the wallet frame made from this seed, never held by the node page - over (slash id, payout script); the payout script is a
//      P2TR output of a key of the seed (pocketPayoutScript). One claim per ticket - a seat answers 200 for a claim it already holds.
//      WHICH SEATS (kanban #6149): only the seats of the slash's census take a claim for it, so they are asked for (GET /slash-seats), seven at a
//      time until two took it (one may say so and drop it); where none is named, every seat the page knows, as before.
//      WHAT WAS LOCKED (spec ruling 19517 on #6149): the claim carries the round's seats' statement of what the player locked, asked for as it is filed
//      (POST /pocket-locked to the seats that signed the ticket). Without one it is filed all the same: the seats gather it and the claim waits,
//      which its row says (`state`).
//   4. it asks the seats how each claim stands (GET /slash-payout?ticket=), also without filing (`file: false`), so the player reads that a claim waits
//      or was left out whenever the page is opened again: nothing about it is kept in the browser.
// Below protocol 42 no seat signs a ticket, so there is nothing to claim and nothing is sent.
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { playerSecretFor, identitySecretFor } from '../../arena-protocol/src/player-key.js';
import { pocketClaimSecret, pocketPayoutSecret, pocketPayoutScript, pocketTicketFromJson, pocketTicketId, pocketTicketStands, POCKET_ORDERS } from '../../arena-protocol/src/pocket.js';
import { slashClaimDigest } from '../../arena-protocol/src/served-file.js';
import { peerAnswer } from '../../arena-protocol/src/peer-answer.js';

const HEX64 = /^[0-9a-f]{64}$/;
const getJson = async (fetcher, url, ms) => {
  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  const t = setTimeout(() => ctl && ctl.abort(), ms);
  try { const r = await fetcher(url, ctl ? { signal: ctl.signal } : {}); return r && r.status === 200 ? peerAnswer(await r.json()) : null; } catch { return null; } finally { clearTimeout(t); }
};

/** A POST's { status, body }, or { status: null, why } where nothing answered. */
const postJson = async (fetcher, url, body, ms) => {
  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  const t = setTimeout(() => ctl && ctl.abort(), ms);
  try {
    const r = await fetcher(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body, ...(ctl && { signal: ctl.signal }) });
    let j = null; try { j = await r.json(); } catch { j = null; }
    return { status: r.status, body: j };
  } catch (e) { return { status: null, why: String((e && e.message) || e) }; } finally { clearTimeout(t); }
};

/** The largest amount a threshold of the seats that signed a ticket sign as locked by its player: { amountMsat, sigs }, or null. The claim door checks it. */
async function lockedOf(fetcher, bases, { ticket, sigs }, need, ms) {
  const signers = new Set(sigs.map((x) => x.seat)), by = new Map();
  const body = JSON.stringify({ round: toHex(ticket.round), player: toHex(ticket.player) });
  await Promise.all(bases.filter((s) => signers.has(String(s.pubkey || '').toLowerCase())).map(async (s) => {
    const { status, body: j } = await postJson(fetcher, `${s.base}/pocket-locked`, body, ms);
    if (status !== 200 || !j || !/^\d{1,19}$/.test(String(j.amountMsat)) || !/^[0-9a-f]{128}$/.test(String(j.sig))) return;
    by.set(String(j.amountMsat), [...(by.get(String(j.amountMsat)) || []), { seat: String(s.pubkey).toLowerCase(), sig: j.sig }]);
  }));
  const [best] = [...by].filter(([, said]) => said.length >= need).sort(([a], [b]) => (BigInt(a) > BigInt(b) ? -1 : 1));
  return best ? { amountMsat: best[0], sigs: best[1] } : null;
}

const CLAIM_SEATS_AT_ONCE = 7, CENSUS_SEATS_MOST = 128;
/** The census seats of a slash as the page's own seats name them: node hex -> base. Empty where none does. */
async function censusOf(fetcher, bases, proof, slashed, ms) {
  const seats = new Map();
  await Promise.all(bases.map(async (s) => {
    const j = await getJson(fetcher, `${s.base}/slash-seats?proof=${proof}`, ms);
    for (const x of (j && Array.isArray(j.seats) ? j.seats.slice(0, CENSUS_SEATS_MOST) : [])) {
      const node = String(x && x.node), base = String((x && x.base) || '').replace(/\/+$/, '');
      if (HEX64.test(node) && node !== slashed && !seats.has(node)) seats.set(node, /^https?:\/\//.test(base) ? base : null);
    }
  }));
  return seats;
}
/** One claim to the seats of its slash. -> the seats' answers [{ status, why, waits }] */
async function postClaim(fetcher, bases, census, body, ms) {
  const own = bases.map((s) => ({ node: String(s.pubkey || '').toLowerCase(), base: s.base }));
  const inCensus = own.filter((s) => census.has(s.node)), named = new Set(own.map((s) => s.node));
  const order = census.size
    ? [...inCensus, ...[...census].filter(([node, base]) => base && !named.has(node)).map(([node, base]) => ({ node, base })), ...own.filter((s) => !census.has(s.node))]
    : own;
  const answers = [], step = census.size ? CLAIM_SEATS_AT_ONCE : order.length;
  for (let i = 0; i < order.length && answers.filter((a) => a.status === 200 || a.status === 201).length < 2; i += step) {
    answers.push(...await Promise.all(order.slice(i, i + step).map(async (s) => {
      const { status, body: j, why } = await postJson(fetcher, `${s.base}/slash-claim`, body, ms);
      return { status, why: why || (j && j.why), waits: j && j.waits };
    })));
  }
  return answers;
}

const TICKETS_PER_ASK = 64;
/** What a claim comes to, the worst first: of two states as many seats name, the player is told the worse. */
const CLAIM_STATES = ['left out', 'waiting', 'small', 'nothing lost', 'behind', 'listed'];
/** How the seats say the claims on one slash stand: ticket id -> the state most of them name. A ticket no seat holds a claim for is not in it. */
async function statesOf(fetcher, bases, proof, tickets, ms) {
  const said = new Map();   // ticket -> state -> how many seats
  for (let i = 0; i < tickets.length; i += TICKETS_PER_ASK) {
    const some = tickets.slice(i, i + TICKETS_PER_ASK);
    await Promise.all(bases.map(async (s) => {
      const j = await getJson(fetcher, `${s.base}/slash-payout?proof=${proof}&ticket=${some.join(',')}`, ms);
      for (const { ticket, state } of new Map((j && Array.isArray(j.claims) ? j.claims : []).map((c) => [c && c.ticket, c || {}])).values()) {
        if (!some.includes(ticket) || !CLAIM_STATES.includes(state)) continue;
        if (!said.has(ticket)) said.set(ticket, new Map());
        said.get(ticket).set(state, (said.get(ticket).get(state) || 0) + 1);
      }
    }));
  }
  return new Map([...said].map(([ticket, by]) => [ticket, [...by].sort((a, b) => b[1] - a[1] || CLAIM_STATES.indexOf(a[0]) - CLAIM_STATES.indexOf(b[0]))[0][0]]));
}

/** What the page tells the player about its claims (`r` claimPocketsAfterSlash's answer). A claim that waits or was left out is never called taken or paid. */
export function claimWords(r) {
  if (!r.slashes) return 'No node is slashed for a foreign file.';
  const n = (state) => r.claims.filter((c) => c.state === state).length, open = r.claims.filter((c) => !c.state);
  const of = (count, one, many) => (count === 1 ? `1 claim ${one}` : `${count} claims ${many}`);
  const lines = [
    n('listed') && `${of(n('listed'), 'is', 'are')} accepted and waiting: sent on chain together with others to your wallet's payout key.`,
    n('behind') && `${of(n('behind'), 'is', 'are')} held by the seats and not in the payout now: another claim of yours or an earlier one comes first.`,
    n('waiting') && `${of(n('waiting'), 'waits and is', 'wait and are')} not paid yet: too few seats have confirmed your ticket or what you locked with it. The seats keep asking; look here again later.`,
    n('left out') && `${of(n('left out'), 'was', 'were')} left out of the payout and not paid: too few seats had confirmed your ticket or what you locked with it when the claims closed.`,
    n('nothing lost') && `${of(n('nothing lost'), 'is', 'are')} worth nothing: all of the ticket reached the round.`,
    n('small') && `${of(n('small'), 'is', 'are')} too small to be paid on chain.`,
    open.length && (open.every((c) => c.unfiled) ? `${open.length} ticket(s) of yours at a slashed node are not claimed yet.` : `${of(open.length, 'was', 'were')} not taken: ${open.find((c) => c.why)?.why || 'no seat answered'}`),
  ].filter(Boolean);
  return lines.join(' ') || 'No open ticket of yours at a slashed node.';
}

/**
 * `seed` the player's seed (32 bytes); `curve` { pointX, signSchnorr, verify }; `seats` [{ base, pubkey hex }] census seats to ask (never the
 * slashed node alone); `need(roundHex)` the threshold of a ticket's round (default: a majority of the seats that answered for it is not enough -
 * the caller names it; 5 for a 7-seat round). `file` false: nothing is filed, only read. -> { slashes, claims: [{ node, slash, ticket, status, why, state?,
 * unfiled? }] }: `state` one of CLAIM_STATES, `unfiled` a ticket no seat holds a claim for.
 */
export async function claimPocketsAfterSlash({ seed, curve, seats, fetcher = fetch, need = () => 5, ms = 8000, file = true }) {
  if (!(seed instanceof Uint8Array) || seed.length !== 32) throw new Error('claims are made by the login page\'s own seed');
  const bases = (seats || []).filter((s) => s && s.base);
  // 1. the slashes: a proof any seat holds with slashed true (each seat judged it itself, version 42 in force)
  const slashes = new Map();   // node hex -> Set of proof ids
  await Promise.all(bases.map(async (s) => {
    const j = await getJson(fetcher, `${s.base}/served-file-proofs`, ms);
    for (const p of (j && Array.isArray(j.proofs) ? j.proofs : [])) {
      if (!p || p.slashed !== true || !HEX64.test(String(p.node)) || !HEX64.test(String(p.proof))) continue;
      if (!slashes.has(p.node)) slashes.set(p.node, new Set());
      slashes.get(p.node).add(p.proof);
    }
  }));
  const claims = [];
  if (!slashes.size) return { slashes: 0, claims };
  const payoutKey = curve.pointX(pocketPayoutSecret(seed)), payTo = toHex(pocketPayoutScript(payoutKey));
  const censuses = new Map();   // proof id -> censusOf
  for (const [node, proofs] of slashes) {
    const secret = pocketClaimSecret(seed, fromHex(node)), claimHex = toHex(curve.pointX(secret));
    // 2. this player's tickets at that node, each with every seat's signature
    const byId = new Map(), others = bases.filter((s) => String(s.pubkey || '').toLowerCase() !== node);
    await Promise.all(others.map(async (s) => {
      const j = await getJson(fetcher, `${s.base}/pocket-tickets?claim=${claimHex}`, ms);
      for (const t of (j && Array.isArray(j.tickets) ? j.tickets : [])) {
        let tk; try { tk = pocketTicketFromJson(t.ticket); } catch { continue; }
        if (toHex(tk.hoster) !== node || toHex(tk.claimKey) !== claimHex) continue;
        const id = toHex(pocketTicketId(tk));
        if (!byId.has(id)) byId.set(id, { ticket: tk, json: t.ticket, sigs: [] });
        if (HEX64.test(String(t.seat)) && /^[0-9a-f]{128}$/.test(String(t.sig))) byId.get(id).sigs.push({ seat: String(t.seat), sig: String(t.sig) });
      }
    }));
    if (!file) {
      for (const slash of proofs) {
        const states = await statesOf(fetcher, others, slash, [...byId.keys()], ms);
        for (const id of byId.keys()) claims.push({ node, slash, ticket: id, status: null, why: null, ...(states.has(id) ? { state: states.get(id) } : { unfiled: true }) });
      }
      continue;
    }
    // 3. one claim per ticket and slash, to the seats of the slash (they gossip it too)
    for (const [id, t] of byId) {
      const seatsOfTicket = t.sigs.map((x) => x.seat);
      const st = pocketTicketStands(t.ticket, t.sigs, { seats: seatsOfTicket, need: need(toHex(t.ticket.round)), verify: curve.verify });
      if (!st.ok) { claims.push({ node, ticket: id, status: null, why: st.why }); continue; }
      // THE CLAIM KEY IS THE TICKET'S PLAYER KEY (ruling 16257/16263 on kanban #5092): the entry's round key the wallet frame made from this seed
      // (playerSecretFor, the order found by its public key); the ticket's claimKey field only finds the tickets here, it signs nothing
      let player = null;
      for (let o = 0; o < POCKET_ORDERS && !player; o++) { const sk = playerSecretFor(seed, t.ticket.round, o); if (toHex(curve.pointX(sk)) === toHex(t.ticket.player)) player = sk; }
      if (!player && toHex(curve.pointX(identitySecretFor(seed))) === toHex(t.ticket.player)) player = identitySecretFor(seed);
      if (!player) { claims.push({ node, ticket: id, status: null, why: 'that ticket\'s player key is not one this seed makes' }); continue; }
      const locked = await lockedOf(fetcher, bases, t, need(toHex(t.ticket.round)), ms);
      for (const slash of proofs) {
        const sig = toHex(curve.signSchnorr(slashClaimDigest({ slashId: slash, payTo }), player));
        const body = JSON.stringify({ slash, ticket: t.json, sigs: t.sigs, payTo, sig, ...(locked && { locked }) });
        if (!censuses.has(slash)) censuses.set(slash, await censusOf(fetcher, bases, slash, node, ms));
        const answers = await postClaim(fetcher, bases, censuses.get(slash), body, ms);
        const took = answers.find((a) => a.status === 201 || a.status === 200);
        claims.push({ node, slash, ticket: id, status: took ? took.status : (answers[0] && answers[0].status), why: took ? null : [...new Set(answers.map((a) => a.why).filter(Boolean))].slice(0, 2).join(' | ') || 'no seat took it', ...(took && { state: took.waits ? 'waiting' : 'listed' }) });
      }
    }
    // 4. how each stands: a claim filed again after the window's end is refused at the door, and was paid or left out all the same
    for (const slash of proofs) {
      const mine = claims.filter((c) => c.slash === slash && c.node === node), states = await statesOf(fetcher, others, slash, mine.map((c) => c.ticket), ms);
      for (const c of mine) if (states.has(c.ticket)) c.state = states.get(c.ticket);
    }
  }
  return { slashes: slashes.size, claims, payTo };
}
