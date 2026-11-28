// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHETHER THIS NODE CAN BE DRAWN FOR EACH GAME (kanban #3935, measured 2026-11-28 on an outside node on 2026.1.9.30: it served Rock Paper
// Scissors v1-v14, but its bond's advertisement - posted by 2026.1.9.29 - named RPS v1-v5 only and declared protocols up to 31, the live RPS
// rounds run v14 on protocol 33, and the advertisement update that names them could not be paid from its empty wallet. RPS was ~90 % of the
// network's rounds; the node was in none of their censuses, and nothing on its owner page said so). Per game: served here, named by the
// advertisement the census reads, the protocol the advertisement declares, and the game's share of the network's open rounds - and why
// not, in plain words, with what the operator can do.
import { toHex } from '../../arena-protocol/src/hash.js';

const hex = (x) => (typeof x === 'string' ? x : toHex(x));
const pct = (x) => `${Math.round(x * 100)} %`;
/** The wallet top-up an advertisement update needs (its two transactions' fees at testnet4 rates, with room). */
export const ADVERT_UPDATE_TOPUP_SATS = 2000;

/**
 * `served` the games this seat hosts ([{ gameId, name, title, manifest: { version } }]); `entry` this node's newest census entry as read
 * ({ hostedGames: [id], protocols: [n] | null } or null: not in any census held); `speaks` the protocol versions this release speaks;
 * `live` { name: open rounds } across the network (null: not known); `apps` the installer's apps with their Hosted switch
 * ([{ id, title, hosted }] or null: not an installer node). Answers { games: [...], warnings: [...] }.
 */
export function gameStanding({ served = [], entry = null, speaks = [], live = null, apps = null }) {
  const byName = new Map();
  for (const g of served) {
    if (!g || !g.gameId) continue;
    const k = g.name || hex(g.gameId);
    const v = Number((g.manifest && g.manifest.version) || 0);
    const t = byName.get(k) || { name: k, title: g.title || k, versions: [] };
    t.versions.push({ id: hex(g.gameId), version: v });
    byName.set(k, t);
  }
  const advertised = new Set(((entry && entry.hostedGames) || []).map(hex));
  const declared = entry && Array.isArray(entry.protocols) ? entry.protocols.map(Number) : null;
  const top = (l) => (l.length ? Math.max(...l) : null);
  const behind = declared && speaks.length ? speaks.map(Number).filter((v) => v > (top(declared) ?? -1)) : [];
  const total = live ? Object.values(live).reduce((t, n) => t + Number(n || 0), 0) : 0;
  const appOf = (name) => (apps || []).find((a) => name === a.id || name.startsWith(`${a.id}-`)) || null;
  const names = new Set([...byName.keys(), ...Object.keys(live || {}).filter((n) => Number(live[n]) > 0)]);
  for (const a of apps || []) if (![...names].some((n) => n === a.id || n.startsWith(`${a.id}-`))) names.add(a.id);
  const games = [];
  for (const name of names) {
    const t = byName.get(name) || { name, title: name, versions: [] };
    const app = appOf(name);
    const newest = t.versions.length ? t.versions.reduce((x, y) => (y.version > x.version ? y : x)) : null;
    const rounds = live ? Number(live[name] || 0) : null;
    const share = live && total > 0 ? rounds / total : null;
    let eligible, why;
    if (!newest) { eligible = false; why = app && app.hosted === false ? 'not hosted: you took it out (Apps, Hosted)' : 'not hosted: this node does not serve it'; }
    else if (!entry) { eligible = false; why = 'this node is in no census held here yet (its bond is new, or the seat just started)'; }
    else if (!advertised.has(newest.id)) {
      eligible = false;
      const named = t.versions.filter((v) => advertised.has(v.id)).map((v) => v.version);
      why = `served here up to v${newest.version}, but the advertisement the census reads names ${named.length ? `only v${Math.min(...named)}-v${Math.max(...named)}` : 'no version of it'}: `
        + 'its rounds leave this node out until an advertisement update names it';
    } else if (behind.length) { eligible = null; why = `named, but the advertisement declares protocols up to ${top(declared)} and this release speaks ${behind.join(', ')}: rounds on ${behind.join(' or ')} leave this node out`; }
    else { eligible = true; why = 'named by the advertisement, protocol declared: drawn by bond weight'; }
    games.push({ name, title: t.title, app: app ? app.id : null, hosted: !!newest, newest: newest ? newest.version : null,
      advertised: t.versions.filter((v) => advertised.has(v.id)).length, served: t.versions.length, rounds, share, eligible, why });
  }
  games.sort((x, y) => (y.rounds || 0) - (x.rounds || 0) || x.name.localeCompare(y.name));
  const warnings = [];
  for (const g of games) {
    if (g.eligible === true || g.share === null || g.share < 0.1) continue;
    const fix = !g.hosted ? (g.app ? 'Turn Hosted on for it under Apps.' : 'Install it under Apps.')
      : `The node's games check (every 30 min) sends the advertisement update, paid from the node's wallet - on an empty wallet it is never sent: send about ${ADVERT_UPDATE_TOPUP_SATS.toLocaleString('en-US')} sat to the node's wallet (Bond), and its census takes the update about 6 blocks later.`;
    warnings.push({ kind: `missing ${g.title}`, urgent: g.share >= 0.25, game: g.name, share: g.share,
      says: `${g.title} is ${pct(g.share)} of the network's open rounds and this node ${g.eligible === null ? 'may be' : 'is'} left out of all of them: ${g.why}. ${fix}` });
  }
  return { games, warnings };
}

/**
 * AN ADVERTISEMENT UPDATE THE NODE WALLET CANNOT PAY (kanban #3936): the installer state's `advertUnpaid` (change-roles.js noteUnpaid) and the
 * per-game standing -> the owner page's red warning: the share of the network's open rounds this node is left out of until it is paid (the
 * games it serves that the advertisement does not name, or whose protocol it does not declare), the amount to send and the address. Answers
 * { warning, missedShare } or null when nothing is unpaid.
 */
export function unpaidWarning(unpaid, games = []) {
  if (!unpaid || !unpaid.deposit) return null;
  const left = (games || []).filter((g) => g.hosted && g.eligible !== true && typeof g.share === 'number');
  const known = (games || []).some((g) => typeof g.share === 'number');
  const missedShare = known ? left.reduce((t, g) => t + g.share, 0) : null;
  const send = Number(unpaid.suggestSats || unpaid.sendSats || ADVERT_UPDATE_TOPUP_SATS);
  const share = missedShare === null ? 'an unknown share' : pct(missedShare);
  const what = unpaid.kind === 'games' ? 'the advertisement update that names its new games and protocols' : `its advertisement update (${unpaid.kind})`;
  return { missedShare, warning: { kind: 'advertisement update unpaid', urgent: true, missedShare, sendSats: String(send), deposit: unpaid.deposit,
    haveSats: unpaid.haveSats ?? null, needSats: unpaid.needSats ?? null, sinceMs: unpaid.sinceMs ?? null,
    says: `Your node is not eligible for ${share} of the rounds until you send ${send.toLocaleString('en-US')} sat to ${unpaid.deposit}: `
      + `its wallet holds ${Number(unpaid.haveSats || 0).toLocaleString('en-US')} sat and cannot pay ${what}${unpaid.needSats ? ` (${Number(unpaid.needSats).toLocaleString('en-US')} sat)` : ''}. `
      + 'The node tries again every 5 minutes and sends it as soon as the coins arrive; the census takes it about 6 blocks later.' } };
}

const sats = (x) => Number(x || 0).toLocaleString('en-US');
const minsAgo = (ms, nowMs) => `${Math.max(0, Math.round((nowMs - ms) / 60000))} min ago`;

/**
 * THE NODE WALLET BEFORE AN UPDATE FAILS (kanban #3965): `funds` the refresher's advertFunds answer. Yellow below the fee reserve (about five
 * advertisement updates, kanban #3936), red below the cost of one; nothing while an unpaid update already has the red banner (`unpaid`).
 */
export function advertFundsWarning(funds, unpaid = null) {
  if (!funds || !funds.ok || funds.level === 'ok' || unpaid) return null;
  const short = funds.level === 'short';
  return { kind: short ? 'advertisement funds short' : 'advertisement funds low', urgent: short, level: short ? 'bad' : 'warn',
    haveSats: funds.haveSats, oneSats: funds.oneSats, reserveSats: funds.reserveSats, sendSats: funds.sendSats, deposit: funds.deposit,
    says: short
      ? `Your node wallet holds ${sats(funds.haveSats)} sat, less than one advertisement update costs (${sats(funds.oneSats)} sat): the next update (new games, protocols or address) fails. Send ${sats(funds.sendSats)} sat to ${funds.deposit}.`
      : `Your node wallet holds ${sats(funds.haveSats)} sat, below the fee reserve of ${sats(funds.reserveSats)} sat (about 5 advertisement updates). Send ${sats(funds.sendSats)} sat to ${funds.deposit} so the next updates are paid.` };
}

/**
 * THE ADVERTISEMENT IS STALE (kanban #3965): it names fewer games or protocols than this node serves (`games` gameStanding's rows; `inCensus` this
 * node's entry was found). With the reason - an unpaid update, an update sent and not yet in the census, the last refresh's error, no refresh
 * yet - and the refresher's next time. `check` the refresher's view. Nothing when every hosted game is named and declared.
 */
export function advertStaleWarning({ games = [], inCensus = false, check = null, unpaid = null, nowMs = Date.now() }) {
  if (!inCensus) return null;
  const stale = (games || []).filter((g) => g.hosted && g.eligible !== true);
  if (!stale.length) return null;
  const last = check && check.last;
  const sent = check && check.lastSent;
  let reason;
  if (unpaid) reason = 'the node wallet cannot pay the advertisement update (see the red warning above)';
  else if (sent && sent.atMs && nowMs - sent.atMs < 3 * 3600_000) reason = `the update ${sent.txid} was sent ${minsAgo(sent.atMs, nowMs)}; the census takes it about 6 blocks later`;
  else if (last && !last.ok) reason = `the last refresh (${minsAgo(last.atMs, nowMs)}) failed: ${last.why}`;
  else if (!check || (!last && !check.running)) reason = 'the node is not refreshing its advertisement (its refresher is not running)';
  else if (!last) reason = 'the node has not refreshed its advertisement since it started';
  else reason = `the last refresh (${minsAgo(last.atMs, nowMs)}) found nothing to send; the census may not have taken the last update yet`;
  const next = check && check.nextMs ? ` Next refresh in ${Math.max(0, Math.round((check.nextMs - nowMs) / 60000))} min.` : '';
  const names = stale.map((g) => g.title || g.name);
  return { kind: 'advertisement stale', urgent: true, level: 'bad', action: 'advert-refresh', games: stale.map((g) => g.name), reason,
    says: `Your node's advertisement is stale: it does not name or declare ${names.length === 1 ? names[0] : `${names.length} games it serves (${names.join(', ')})`}, so their rounds leave this node out. Reason: ${reason}.${next}` };
}

/** THE AUTO-UPDATE SERVICE IS NOT RUNNING (kanban #3965): `u` the refresher's updaterState. Yellow; the advertisement is refreshed either way. */
export function updaterWarning(u) {
  if (!u || u.on !== true || u.running !== false) return null;
  return { kind: 'auto update not running', urgent: false, level: 'warn',
    says: `The auto-update service is ${u.installed === false ? 'not installed' : 'not running'}: this node is not moved to new releases. Its advertisement is still refreshed by the node itself. Start it under Services (or: bitcoinarena start updater).` };
}
