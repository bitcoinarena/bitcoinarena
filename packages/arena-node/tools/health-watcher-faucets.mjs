// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE HEALTH WATCHER'S FAUCETS (kanban #5974, #5940). A welcome pool stood empty for 2 hours, another for 2.5 days, before a failed play test
// showed it: the pool keeper (faucet-ecash.mjs) and the gateway say so only in their own logs, and nothing read them. Alerts:
//   faucet-empty:<label>             no ready welcome note at two readings at least 10 min apart; ends as soon as one is ready
//   faucet-unread:<label>            the pool's shelf folder cannot be read for 30 min
//   gateway-no-funds:<label>         "Insufficient funds" in the gateway's journal at two readings within 60 min; ends after 60 min without one
//   gateway-low:<name>:<federation>  the gateway's e-cash in a federation is under the limit (a day of refills), from the watcher's own gateway reading
// Each is said once and once more when it is over (no hourly reminder). Read only: files are counted by name, journal lines only counted.
//
//   HW_FAUCETS='<label>,<shelf folder>,<msat>;...'            the folder is <pool>/<federation id> as faucet-ecash.mjs writes it
//   HW_GATEWAY_LOGS='<label>,unit:<systemd user unit>;...'
//   HW_GATEWAY_MIN='<name>,<federation 8 hex>,<sat>;...'      <name> as in HW_GATEWAYS
//   HW_FAUCETS_EVERY_MIN (5)                                  all empty (the default): the check is off

const MIN = 60000, EMPTY_MS = 10 * MIN, UNREAD_MS = 30 * MIN, WINDOW_MS = 60 * MIN, READ_MS = 15000;

export function faucetsConfig(env = process.env) {
  const rows = (v) => String(v || '').split(';').map((x) => x.split(',').map((y) => y.trim())).filter((r) => r[0]);
  return {
    pools: rows(env.HW_FAUCETS).map(([label, dir, msat]) => ({ label, dir, msat })).filter((p) => String(p.dir).startsWith('/') && /^\d+$/.test(p.msat || '')),
    gateways: rows(env.HW_GATEWAY_LOGS).map(([label, at]) => ({ label, unit: (/^unit:([\w@.-]+)$/.exec(at || '') || [])[1] })).filter((g) => g.unit),
    mins: rows(env.HW_GATEWAY_MIN).map(([name, federation, sat]) => ({ name, federation, sat: Number(sat) })).filter((m) => /^[0-9a-f]{8}$/.test(m.federation || '') && m.sat > 0),
    everyMs: Number(env.HW_FAUCETS_EVERY_MIN || 5) * MIN,
  };
}

/** The pools and gateway logs to read on this pass, or null. */
export const faucetsDue = (c, prev, nowMs) => ((c.pools.length || c.gateways.length) && !(prev && nowMs - prev.atMs < c.everyMs - 5000) ? { pools: c.pools, gateways: c.gateways } : null);

/** A read that hangs (a dead mount) does not hold the pass, whatever `run` does with its own time limit. */
function within(ms, p) {
  let t;
  return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error('no answer')), ms); })]).finally(() => clearTimeout(t));
}

/** `run(cmd, args, options)` as the watcher has it; `prev` is state.faucets. No path, line or command text leaves this: a count or "UNKNOWN". */
export async function readFaucets(run, due, prev, nowMs, limitMs = READ_MS) {
  const ask = (cmd, args) => within(limitMs, run(cmd, args, { timeout: limitMs }));
  const pool = async ({ label, dir, msat }) => {
    try {
      // the name rule of faucet-ecash.mjs ready()
      const names = String(await ask('ls', ['-1', '--', `${dir}/`])).split('\n');
      return { label, ready: names.filter((f) => f.startsWith(`${msat}-`) && f.endsWith('.json')).length };
    } catch { return { label, error: 'its folder cannot be read' }; }
  };
  const gateway = async ({ label, unit }) => {
    const until = Math.floor(nowMs / 1000) * 1000, was = prev && prev.gws && prev.gws[label];
    const since = Math.max((was && was.untilMs) || until, until - WINDOW_MS);   // never read: from now on
    const journal = (...args) => ask('journalctl', ['--user', '-u', unit, ...args, '-o', 'cat', '-q', '--no-pager']);
    try {
      if (!String(await journal('-n', '1')).trim()) throw new Error('no journal');   // a wrong unit name answers nothing and no error
      const text = String(await journal(`--since=@${since / 1000}`, `--until=@${until / 1000}`));
      return { label, count: text.split('\n').filter((l) => l.includes('Insufficient funds')).length, untilMs: until };
    } catch { return { label, error: 'its journal cannot be read' }; }
  };
  const [pools, gateways] = await Promise.all([Promise.all(due.pools.map(pool)), Promise.all(due.gateways.map(gateway))]);
  return { pools, gateways };
}

const hm = (ms) => new Date(ms).toISOString().slice(11, 16);
/** What is kept of the things still configured. */
const keep = (was, keys) => Object.fromEntries(keys.filter((k) => was && was[k]).map((k) => [k, was[k]]));

/** `gateways` are the watcher's gateway readings of this pass (hosts.js readGateway), for the limits. */
export function assessFaucets(readings, c, gateways, problems, st, nowMs, confirm = 2) {
  if (!c.pools.length && !c.gateways.length && !c.mins.length) { delete st.faucets; return; }
  const lowKey = (m) => `${m.name}:${m.federation}`;
  const s = st.faucets = { atMs: 0, ...st.faucets };
  s.pools = keep(s.pools, c.pools.map((p) => p.label)); s.gws = keep(s.gws, c.gateways.map((g) => g.label)); s.low = keep(s.low, c.mins.map(lowKey));
  if (readings) s.atMs = nowMs;
  const say = (p) => problems.push({ alert: true, noRepeat: true, tried: ['nothing (read-only)'], lines: [], ...p });

  for (const r of (readings && readings.pools) || []) {
    if (r.ready > 0) { delete s.pools[r.label]; continue; }
    const x = s.pools[r.label] = { ...s.pools[r.label] };
    if (r.error) { x.unreadMs ??= nowMs; x.lastUnreadMs = nowMs; continue; }   // unread is not "one is ready": an empty pool stays empty
    delete x.unreadMs; delete x.lastUnreadMs; x.emptyMs ??= nowMs; x.lastEmptyMs = nowMs;
  }
  for (const [label, x] of Object.entries(s.pools)) {
    if (x.lastEmptyMs - x.emptyMs >= EMPTY_MS) say({ key: `faucet-empty:${label}`, ticket: '5974', title: `faucet pool ${label}: no welcome note ready since ${hm(x.emptyMs)} UTC`,
      needs: 'the pool keeper\'s journal and the gateway that refills it checked' });
    if (x.lastUnreadMs - x.unreadMs >= UNREAD_MS) say({ key: `faucet-unread:${label}`, ticket: '5974', title: `faucet pool ${label}: not counted since ${hm(x.unreadMs)} UTC, its folder cannot be read`,
      needs: 'the pool\'s folder checked' });
  }

  for (const r of (readings && readings.gateways) || []) {
    if (r.error) continue;   // unread: what is known stays
    const x = s.gws[r.label] = { ...s.gws[r.label], untilMs: r.untilMs };
    if (nowMs - x.lastMs >= WINDOW_MS) { delete x.lastMs; delete x.sinceMs; }
    if (r.count > 0) { if (x.lastMs) x.sinceMs ??= x.lastMs; x.lastMs = nowMs; }
  }
  for (const [label, x] of Object.entries(s.gws)) {
    if (x.sinceMs) say({ key: `gateway-no-funds:${label}`, ticket: '5940', title: `gateway ${label}: "Insufficient funds" again and again since ${hm(x.sinceMs)} UTC`,
      needs: 'the gateway\'s balances checked and filled' });
  }

  for (const m of c.mins) {
    const k = lowKey(m), g = (gateways || []).find((y) => y.name === m.name);
    const f = g && !g.error && (g.federations || []).find((y) => String(y.id).startsWith(m.federation));
    if (f) {
      const sat = Number(BigInt(f.ecashMsat) / 1000n);
      if (sat >= m.sat) delete s.low[k];
      else s.low[k] = { sinceMs: (s.low[k] || {}).sinceMs ?? nowMs, passes: ((s.low[k] || {}).passes || 0) + 1, sat };
    } else problems.push({ key: `gateway-low-unread:${k}`, ticket: '5940', title: `gateway ${m.name}: balance in ${m.federation} UNKNOWN`, lines: [], alert: false });
    const x = s.low[k];
    if (x) say({ key: `gateway-low:${k}`, ticket: '5940', title: `gateway ${m.name}: under ${m.sat.toLocaleString('en-US')} sat left in ${m.federation} since ${hm(x.sinceMs)} UTC`,
      lines: [`${x.sat.toLocaleString('en-US')} sat there`], needs: 'the gateway filled in that federation', alert: x.passes >= confirm });
  }
}

/** The plain log line of a pass that read pools or gateway logs. */
export const faucetsLine = (readings) => [
  ...readings.pools.map((r) => `${r.label} ${r.error ? `UNKNOWN (${r.error})` : `${r.ready} ready`}`),
  ...readings.gateways.map((r) => `${r.label} ${r.error ? `UNKNOWN (${r.error})` : `${r.count} "Insufficient funds" line(s)`}`),
].join('; ');
