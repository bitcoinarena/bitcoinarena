// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SIGNED PAYOUT ATTEMPT, SAID BY ITS CO-SIGNERS (kanban #8594). A PLANNED record is said by its coordinator alone; one that shows it to nobody left the other
// federations free to pay the same proposal. Each guardian seat that gave a share of an attempt's transaction says so under its node key, with the coordinator's
// signed ask for that share beside it (the coordinator is one of the threshold, and it is the one that stays silent). The attempt binds every seat once a threshold
// of its federation's guardians stands behind it, whoever shows it. Under the threshold nothing here binds.
// On the wire: { cosigned: { proposal, attempt, federation, planId, plan, signers: [{ from, sig }], asks: [{ from, sig, list }] } }. It carries no top-level `proposal`, so a seat
// without this file refuses it as no payout record.
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex, fromHex, taggedHash } from '../../arena-protocol/src/hash.js';

export const STANDS_SQL = `CREATE TABLE IF NOT EXISTS reserve_payout_stands (plan_id TEXT PRIMARY KEY, proposal TEXT NOT NULL, federation TEXT NOT NULL, attempt INTEGER NOT NULL,
  plan TEXT NOT NULL, signers TEXT NOT NULL, asks TEXT NOT NULL, stood INTEGER NOT NULL DEFAULT 0)`;
/** An attempt is said again after 1, 2, 4, 8 and then every 12 blocks, this many times in all; a restart begins anew. */
export const SAY_AGAIN_BLOCKS = 12, SAY_AGAIN_MOST = 48;
const OPEN_PER_GUARDIAN = 4;   // attempts of one proposal a guardian stands behind here while they are under the threshold
/** What a co-signer signs: the proposal, the attempt and the plan's id - it stands for no other. */
export const standDigestOf = (x) => taggedHash('ARENA/v1/ReservePayoutCosigned', new TextEncoder().encode(JSON.stringify([x.proposal, x.attempt, x.federation, x.planId, x.from])));
const refuse = (why, status = 422) => ({ ok: false, status, why });
// A FUNDING PLAN'S OWN FIELDS AND NO OTHER, each of a size: its id says nothing of a field it does not know, and a plan padded by one guardian made the word of
// every co-signer too large to be taken. null where it is no such plan
const FIELDS = ['proposal', 'federation', 'reserveKey', 'lnurl', 'amountSats', 'invoiceMsat', 'contractMsat', 'changeMsat', 'invoice', 'paymentHash', 'gatewayUrl', 'gatewayPk', 'expiration', 'nonce', 'attempt'];
const FIELD_MOST = 4096;
export function fundingPlanOf(plan) {
  if (!plan || typeof plan !== 'object' || plan.kind || !Array.isArray(plan.refunds) || !plan.refunds.length) return null;
  const out = {};
  for (const k of FIELDS) { const v = plan[k]; if (v === undefined) continue; if (typeof v !== 'string' || v.length > FIELD_MOST) return null; out[k] = v; }
  for (const x of plan.refunds) if (!x || typeof x !== 'object' || Object.keys(x).length !== 2 || !/^[0-9a-f]{64}:\d{1,9}$/.test(String(x.outpoint)) || typeof x.amountMsat !== 'string' || !/^\d{1,19}$/.test(x.amountMsat)) return null;
  out.refunds = plan.refunds;
  return out;
}
const HEX64 = /^[0-9a-f]{64}$/, HEX128 = /^[0-9a-f]{128}$/;

/** Does a federation stand HALTED or CLOSED? By the kept record only as its pinned nodes signed it (pinnedStatusOf), else by the halt proof alone. */
export const stoppedBy = (records, halts) => (fed) => { const f = String(fed).toLowerCase(), r = records(), h = halts();
  return !!(r && typeof r.pinnedStatusOf === 'function' && ['HALTED', 'CLOSED'].includes(String(r.pinnedStatusOf(f)))) || !!(h && h.haltedFederations().includes(f)); };

/** `rules`: the plan helpers of reserve-payout.js { planIdOf, attemptOf, nonceOf, planFits, askDigestOf }. */
export function createPayoutStands({ db, me, sign, broadcast, guardians, passed, tip, rules }) {
  db.exec(STANDS_SQL);
  const row = (id) => db.prepare('SELECT * FROM reserve_payout_stands WHERE plan_id = ?').get(String(id)) || null;
  const good = (sig, digest, from) => { try { return HEX64.test(from) && HEX128.test(sig) && schnorr.verify(fromHex(sig), digest, fromHex(from)); } catch { return false; } };
  function keep(c, signers, asks, g) {
    const old = row(c.planId), held = old ? JSON.parse(old.signers) : [];
    const all = [...held, ...signers.filter((s) => !held.some((h) => h.from === s.from))], by = old ? JSON.parse(old.asks) : [];
    for (const a of asks) if (!by.some((h) => h.from === a.from)) by.push(a);   // a second coordinator's ask is a voice of its own
    const behind = new Set(all.map((s) => s.from).concat(by.map((a) => a.from)).filter((f) => g.members.includes(f)));
    // WHOEVER CHEATS SAYS NOTHING: of the signatures a transaction needs, as many may be silent as the federation can lose (5 of 7: two), so the others' voices
    // are enough. Fewer voices than that cannot all be cheaters' either
    const enough = Number.isInteger(g.needed) && g.needed > 0 ? Math.max(1, 2 * g.needed - g.members.length) : Infinity;
    const stood = (old && old.stood) || behind.size >= enough ? 1 : 0;
    db.prepare('INSERT OR REPLACE INTO reserve_payout_stands (plan_id, proposal, federation, attempt, plan, signers, asks, stood) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(c.planId, c.proposal, c.federation, c.attempt, old ? old.plan : JSON.stringify(c.plan), JSON.stringify(all), JSON.stringify(by), stood);
    // one guardian's made-up attempts fill no table: its oldest ones under the threshold go
    if (!stood) for (const s of signers) {
      const his = db.prepare('SELECT plan_id, signers FROM reserve_payout_stands WHERE proposal = ? AND federation = ? AND stood = 0 ORDER BY attempt DESC').all(c.proposal, c.federation)
        .filter((x) => JSON.parse(x.signers).some((y) => y.from === s.from));
      for (const x of his.slice(OPEN_PER_GUARDIAN)) { const left = JSON.parse(x.signers).filter((y) => y.from !== s.from);
        if (left.length) db.prepare('UPDATE reserve_payout_stands SET signers = ? WHERE plan_id = ?').run(JSON.stringify(left), x.plan_id);
        else db.prepare('DELETE FROM reserve_payout_stands WHERE plan_id = ?').run(x.plan_id); }
    }
    return stood === 1;
  }
  /** What another seat showed: kept with every signature that stands, and whether the attempt binds here now. */
  function take(msg) {
    const m = msg && msg.cosigned, p = m && fundingPlanOf(m.plan), c = m && { ...m, plan: p };
    if (!c || !p || !HEX64.test(String(c.proposal)) || Object.keys(m.plan).some((k) => p[k] === undefined && k !== 'verify')) return refuse('no co-signed payout attempt');
    if (p.proposal !== c.proposal || p.federation !== c.federation || rules.attemptOf(p) !== c.attempt || c.attempt < 0) return refuse('the plan is of another proposal, attempt or federation than it is shown for');
    if (!rules.planFits(p)) return refuse('the plan is larger than any transaction the federation takes', 413);
    if (rules.planIdOf(p) !== c.planId || p.nonce !== toHex(rules.nonceOf(c.proposal, c.attempt))) return refuse('the plan is not its id, or carries another nonce than its attempt\'s');
    const g = guardians().get(c.federation);
    if (!g) return refuse('this seat holds no guardian set for that federation', 409);
    if (!(passed() || []).some((v) => v.id === c.proposal)) return refuse('that proposal is not to be paid here now', 409);
    if (!Array.isArray(c.signers) || c.signers.length > g.members.length) return refuse('more signers than that federation has guardians');
    const signers = [];
    for (const s of c.signers) if (s && g.members.includes(s.from) && !signers.some((x) => x.from === s.from) && good(s.sig, standDigestOf({ ...c, from: s.from }), s.from)) signers.push({ from: s.from, sig: s.sig });
    if (!signers.length) return refuse('no guardian of that federation signed that attempt of that proposal', 401);
    const asks = (Array.isArray(c.asks) ? c.asks.slice(0, g.members.length) : []).filter((a) => a && typeof a.list === 'string' && a.list.length <= 16384 && g.members.includes(a.from)
      && good(a.sig, rules.askDigestOf({ ask: 'share', kind: 'tx', planId: c.planId, list: a.list, from: a.from }), a.from)).map((a) => ({ from: a.from, sig: a.sig, list: a.list }));
    return { ok: true, stood: keep(c, signers, asks, g) };
  }
  const said = new Map();   // plan id -> { n, next }
  function say(planId) {
    const r = row(planId); if (!r) return;
    const h = tip(), s = said.get(planId) || { n: 0 };
    said.set(planId, { n: s.n + 1, next: Number.isInteger(h) ? h + Math.min(2 ** s.n, SAY_AGAIN_BLOCKS) : null });
    try { broadcast({ cosigned: { proposal: r.proposal, attempt: Number(r.attempt), federation: r.federation, planId, plan: JSON.parse(r.plan), signers: JSON.parse(r.signers), asks: JSON.parse(r.asks) } }); } catch { /* said again */ }
  }
  /** This seat gave its share of `plan`'s transaction; `ask`: the coordinator's signed ask for it (null: this seat's own). */
  function signedHere(given, ask = null) {
    const g = guardians().get(given.federation), plan = fundingPlanOf(given); if (!sign || !g || !plan) return;
    const c = { proposal: plan.proposal, attempt: rules.attemptOf(plan), federation: plan.federation, planId: rules.planIdOf(plan), plan };
    const had = row(c.planId); if (had && JSON.parse(had.signers).some((s) => s.from === me) && (!ask || JSON.parse(had.asks).some((a) => a.from === ask.from))) return;
    keep(c, [{ from: me, sig: toHex(sign(standDigestOf({ ...c, from: me }))) }], ask ? [ask] : [], g);
    say(c.planId);
  }
  /** A pass: the attempts of `plans` this seat signed are said again when it is time, also those signed just before a restart. */
  function sayAgain(plans) {
    for (const plan of plans) { const id = rules.planIdOf(plan), s = said.get(id), h = tip();
      if (!row(id)) { signedHere(plan); continue; }
      if (!s || (s.n < SAY_AGAIN_MOST && Number.isInteger(h) && (s.next === null || h >= s.next))) say(id); }
  }
  /** The attempts of a proposal that a threshold of their federation's guardians stands behind. */
  const stoodOf = (pid) => db.prepare('SELECT federation, plan FROM reserve_payout_stands WHERE proposal = ? AND stood = 1 ORDER BY federation, attempt').all(String(pid)).map((x) => ({ federation: x.federation, plan: JSON.parse(x.plan) }));
  return { take, signedHere, sayAgain, stoodOf };
}
