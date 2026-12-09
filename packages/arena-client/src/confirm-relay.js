// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE LOGIN PAGE'S CONFIRMATION RELAY (kanban #4501, RULED 2026-12-09 comment 13888): since #4406 the confirmation window <login page>?confirm=<round> is
// the login page, which holds the wallet and frames the app. It passes the round in the frame's boot (boot.confirm) and relays, both ways and nothing
// else: its window.opener's confirm messages into the frame (confirm-in, with the origin the browser gave), the frame's answers back to the opener
// (confirm-out) - an answer only to an origin that asked in this window. Every check (the hoster origins, the words, the player's confirmation, the
// signature) stays in the app (index.html confirmPage). arena-frame/1 additions: boot.confirm, confirm-in, confirm-out.
import { CONFIRM_REQUEST, CONFIRM_ANSWER, CONFIRM_READY } from './handoff.js';

/** The confirm kinds the relay carries in, and out. */
const IN_KINDS = new Set([CONFIRM_REQUEST]);
const OUT_KINDS = new Set([CONFIRM_ANSWER, CONFIRM_READY]);
const isOrigin = (o) => { try { const u = new URL(String(o)); return u.origin === String(o) && (u.protocol === 'https:' || u.protocol === 'http:'); } catch { return false; } };

/** The round a login page address asks a confirmation for (?confirm=<64 hex>), lower case, or null. */
export function confirmOfSearch(search) {
  let q; try { q = new URLSearchParams(String(search || '').replace(/^\?/, '')); } catch { return null; }
  const r = String(q.get('confirm') || '').toLowerCase();
  return /^[0-9a-f]{64}$/.test(r) ? r : null;
}

/**
 * A message to the login page, for its frame: { t: 'confirm-in', origin, data } when it is a confirm request from this window's opener in a
 * confirmation window (the asker's origin kept in `askers`), else null - dropped.
 */
export function confirmRelayIn({ event, opener, confirm, askers }) {
  if (!confirm || !opener || !event || event.source !== opener || !isOrigin(event.origin)) return null;
  const d = event.data;
  if (!d || typeof d !== 'object' || !IN_KINDS.has(d.type)) return null;
  if (askers) askers.add(event.origin);
  return { t: 'confirm-in', origin: event.origin, data: d };
}

/**
 * The frame's confirm-out, for the opener: { origin, data } - an answer only to an origin that asked in this window; the window's ready (it carries
 * the round only; the game waits for it before it asks) to the origin the frame names; never with no opener or a wildcard - else null.
 */
export function confirmRelayOut({ message, opener, askers }) {
  if (!opener || !message || message.t !== 'confirm-out' || !isOrigin(message.origin)) return null;
  const d = message.data;
  if (!d || typeof d !== 'object' || !OUT_KINDS.has(d.type)) return null;
  if (d.type !== CONFIRM_READY && !(askers && askers.has(message.origin))) return null;
  return { origin: message.origin, data: d };
}

/**
 * THE WAY BACK, FOR THE FRAME (kanban #4506 (4), rc3 smoke #3896 comment 13915): the login page opened as ?returned=<round>&via=<node keys> - the
 * hoster's way back (§25B.4) - booted its frame with config and wallet only, the app read its own empty address, showed no result and moved the
 * player on to the closed round. Answers { returned, via } (the round, and at most 16 distinct node keys, lowercase hex) for the boot, or null.
 */
export function returnedOfSearch(search) {
  let q; try { q = new URLSearchParams(String(search || '').replace(/^\?/, '')); } catch { return null; }
  const returned = String(q.get('returned') || '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(returned)) return null;
  const via = [];
  for (const k of String(q.get('via') || '').split(',').slice(0, 16)) { const x = k.trim().toLowerCase(); if (/^[0-9a-f]{64}$/.test(x) && !via.includes(x)) via.push(x); }
  return { returned, via };
}
