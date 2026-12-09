// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A THEFT'S EVIDENCE, EXPORTED AND VERIFIED BY THE STAKE-LOCK TOOL (kanban #1093 part 2, ruling #1109 X, the decoder of kanban #1108).
//
// The proof carries every signed session it stands on, as consensus bytes, and the federation's client config they verify against (theft-slash.js). Two tool modes do the Fedimint side,
// with the stock client crates and no fork:
//   --mode session-export --data-dir D --from N --to M --out F   writes F, one JSON object { federationId, config (hex, the client config's consensus bytes),
//                                                                firstSession, sessions: [hex, each SignedSessionOutcome's consensus bytes, verified as session-audit verifies it] }
//   --mode theft-verify  (stdin: theft-slash.js theftVerifyInput)   answers the line THE SESSION VERIFIER names in theft-slash.js; reads no guardian and needs no client directory
// A tool without a mode answers no such line: a theft's proof is then not built (null) and not judged (undefined), never false.
import { spawn as spawnDefault } from 'node:child_process';
import { readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { fromHex } from '../../arena-protocol/src/hash.js';
import { THEFT_VERIFY_MODE } from '../../arena-protocol/src/theft-slash.js';

/** The last JSON line a tool printed, or null. */
const lastJson = (out) => { for (const l of String(out).trim().split('\n').reverse()) { if (!l.startsWith('{')) continue; try { return JSON.parse(l); } catch { return null; } } return null; };

/**
 * `bin` the stake-lock tool (ARENA_STAKE_LOCK_BIN) or null; `dirOf(fid hex)` the client directory of a federation this seat audits, or null; `spawn` child_process.spawn's shape.
 * Answers { theftEvidenceOf(fid, alarm), verifySessions(input) } for federation-records.js.
 */
// AN UNBACKED SPEND'S EVIDENCE (kanban #1093, the devnet theft 2026-12-07: the seats raised and confirmed the alarm, and no guardian's bond was ever
// started - this side said "not wired" and built nothing): `spendOf(fid, alarm)` -> { outpoint 'txid:vout' (display), height } the spend watch's
// (reserve-spend-watch.js) spend of the reserve output, `rawTxOf(txid, height)` -> the spending transaction's bytes, `lastSessionOf(fid)` -> the last
// session this seat's audit read. The sessions are exported from 0 to it, the tool names the session that created the reserve outpoint, and the proof
// carries the sessions from that one on (theft-slash.js sessionsShowMark), once they reach the spend's height.
export function theftTools({ bin, dirOf = () => null, spawn = spawnDefault, log = () => {}, timeoutMs = 900000, spendOf = null, rawTxOf = null, lastSessionOf = null }) {
  const said = new Set();
  const once = (k, line) => { if (!said.has(k)) { said.add(k); log(line); } };
  const runTool = (args, stdin = null) => new Promise((done) => {
    let out = '', err = '';
    let child; try { child = spawn(bin, args, { stdio: ['pipe', 'pipe', 'pipe'] }); } catch (e) { done({ error: e.message }); return; }
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, timeoutMs);
    child.stdout.on('data', (b) => { out += b; });
    child.stderr.on('data', (b) => { err += b; });
    child.on('error', (e) => { clearTimeout(timer); done({ error: e.message }); });
    child.on('close', () => { clearTimeout(timer); done(lastJson(out) || { error: String(err).trim().slice(-400) || 'no answer' }); });
    if (stdin !== null) child.stdin.end(stdin); else child.stdin.end();
  });

  /** The tool's word on a proof's sessions: its `theft-verify` line, or undefined where no tool or no such mode runs here. */
  async function verifySessions(input) {
    if (!bin) return undefined;
    const got = await runTool(['--mode', THEFT_VERIFY_MODE], JSON.stringify(input));
    if (!got || got.mode !== THEFT_VERIFY_MODE) { once('verify', `[theft] the stake-lock tool verifies no theft proof here: ${(got && got.error) || 'no theft-verify line'}`); return undefined; }
    return got;
  }

  /**
   * A theft's evidence for its proof: inflation, every signed session from 0 to the alarm's session, exported from this seat's client of that federation. An unbacked spend needs the reserve
   * outpoint's creating session and the spend from the spend watch (reserve-spend-watch.js), which no seat runs yet: null, said once.
   */
  async function theftEvidenceOf(fid, alarm) {
    if (!alarm) return null;
    const dir = dirOf(fid);
    if (!bin || !dir) { once(`dir:${fid}`, `[theft] ${String(fid).slice(0, 16)}: no client of that federation to export its sessions from`); return null; }
    const exportTo = async (last) => {
      const file = join(dir, `theft-sessions-${last}.json`);
      const got = await runTool(['--mode', 'session-export', '--data-dir', dir, '--from', '0', '--to', String(last), '--out', file]);
      let ex = null;
      try { ex = JSON.parse(readFileSync(file, 'utf8')); } catch { ex = null; } finally { try { unlinkSync(file); } catch { /* none written */ } }
      if (!ex || !Array.isArray(ex.sessions) || typeof ex.config !== 'string' || ex.firstSession !== 0 || ex.sessions.length !== last + 1) {
        once(`export:${fid}:${last}`, `[theft] ${String(fid).slice(0, 16)}: the sessions were not exported: ${(got && got.error) || 'no session-export file'}`);
        return null;
      }
      return ex;
    };
    if (alarm.kind === 'unbacked-spend') {
      const sp = typeof spendOf === 'function' ? await spendOf(fid, alarm) : null;
      const last = typeof lastSessionOf === 'function' ? await lastSessionOf(fid) : null;
      if (!sp || !sp.outpoint || !Number.isInteger(last) || last < 0) { once(`unbacked:${fid}`, `[theft] ${String(fid).slice(0, 16)}: no spend watch row or audited session for that unbacked spend yet`); return null; }
      const raw = typeof rawTxOf === 'function' ? await rawTxOf(String(alarm.txid), Number(sp.height)) : null;
      if (!raw) { once(`raw:${fid}`, `[theft] ${String(fid).slice(0, 16)}: the spending transaction ${String(alarm.txid).slice(0, 16)} was not read`); return null; }
      const at = String(sp.outpoint).lastIndexOf(':');
      // kanban #4480: the reserve's own transaction, so a walletv2 first deposit's taking session is found by its output's script
      const reserveRaw = await rawTxOf(String(sp.outpoint).slice(0, at).toLowerCase(), Number(sp.height)).catch(() => null);
      const reserveTx = reserveRaw ? (reserveRaw instanceof Uint8Array ? reserveRaw : fromHex(String(reserveRaw))) : null;
      const ex = await exportTo(last);
      if (!ex) return null;
      const v = await verifySessions({ federationId: String(fid).toLowerCase(), config: ex.config, firstSession: 0, sessions: ex.sessions, spendTxid: String(alarm.txid).toLowerCase(), reserve: sp.outpoint,
        ...(reserveTx ? { reserveTx: Buffer.from(reserveTx).toString('hex') } : {}) });
      if (!v || !Number.isInteger(v.outpointCreatedAt)) { log(`[theft] ${String(fid).slice(0, 16)}: sessions 0-${last} do not name the reserve outpoint ${sp.outpoint} as pegged in`); return null; }
      if (!(Number.isInteger(v.coversHeight) && v.coversHeight >= Number(sp.height))) { log(`[theft] ${String(fid).slice(0, 16)}: sessions 0-${last} reach height ${v.coversHeight}, the spend is at ${sp.height}: waits`); return null; }
      return { mark: { kind: 'unbacked-spend', height: Number(alarm.height), session: last, spendTxid: fromHex(String(alarm.txid).toLowerCase()) }, config: fromHex(ex.config),
        firstSession: v.outpointCreatedAt, sessions: ex.sessions.slice(v.outpointCreatedAt).map((s) => fromHex(s)),
        reserve: { txid: fromHex(String(sp.outpoint).slice(0, at).toLowerCase()), vout: Number(String(sp.outpoint).slice(at + 1)) }, spendTx: raw instanceof Uint8Array ? raw : fromHex(String(raw)), ...(reserveTx ? { reserveTx } : {}) };
    }
    if (alarm.kind !== 'inflation') return null;
    const ex = await exportTo(alarm.session);
    if (!ex) return null;
    // THE MARK'S HEIGHT IS THE INFLATION SESSION'S CONSENSUS HEIGHT (kanban #4492, RULED comment 13863 point 1): a signed, shared fact, never this
    // seat's chain tip at its audit pass (no signed session reached the tip, so the cap waited for good)
    const v = await verifySessions({ federationId: String(fid).toLowerCase(), config: ex.config, firstSession: 0, sessions: ex.sessions });
    if (!v || !Number.isInteger(v.coversHeight) || v.verified !== ex.sessions.length) { once(`inflation-height:${fid}`, `[theft] ${String(fid).slice(0, 16)}: sessions 0-${alarm.session} were not verified here: the inflation mark's height waits`); return null; }
    return { mark: { kind: 'inflation', height: v.coversHeight, session: alarm.session }, config: fromHex(ex.config), firstSession: 0, sessions: ex.sessions.map((s) => fromHex(s)) };
  }
  return { theftEvidenceOf, verifySessions };
}
