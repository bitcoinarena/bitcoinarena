// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE OWNER'S READS (prepub K-20, kanban #4876): GET /owner/dev (the dev clients' balances, an expensive uncached read), /owner/dev/donations,
// /owner/held-payouts and /owner/theft-held answered anyone; GET /owner/version named the machine (its id, load, cores, OS) and GET /owner,
// before a claim, the claim file's full path - the OS user name in it. Now those reads take either an operator token with the read scope
// (Authorization: Bearer, §27A.7.7) or the owner's signed request in the X-Arena-Owner-Read header (action "read", args { path } - the
// path asked, so one signature opens one door, and each is used once, as every owner request). The public pages keep what they read:
// /owner/version without the machine, GET /owner with the claim file's name under "~" instead of the home directory.
import { homedir } from 'node:os';

/** The GET paths only the owner (or a read token) is answered on. */
export const OWNER_READ_PATHS = Object.freeze(['/owner/dev', '/owner/dev/donations', '/owner/held-payouts', '/owner/theft-held']);
export const OWNER_READ_HEADER = 'x-arena-owner-read';

/** Is this GET the owner's (or a read token's)? `owner`: owner.js's { authorize }; `operatorTokens`: operator-tokens.js's { check }. */
export function ownerReadAllowed({ headers = {}, path, owner = null, operatorTokens = null }) {
  if (operatorTokens && headers.authorization) {
    try { if (operatorTokens.check(headers.authorization, 'read').ok) return true; } catch { /* not a token */ }
  }
  const h = headers[OWNER_READ_HEADER];
  if (!h || !owner || typeof owner.authorize !== 'function') return false;
  let req; try { req = JSON.parse(String(h)); } catch { return false; }
  if (!req || typeof req !== 'object' || !req.args || req.args.path !== path) return false;
  try { return owner.authorize(req, 'read').ok === true; } catch { return false; }
}

/** The claim file as a stranger may see it: the home directory written as "~" (no OS user name). */
export function publicClaimFile(file, home = homedir()) {
  if (!file) return null;
  const s = String(file);
  return home && s.startsWith(home) ? '~' + s.slice(home.length) : s.replace(/^\/(?:home|Users)\/[^/]+/, '~').replace(/^[A-Za-z]:\\Users\\[^\\]+/, '~');
}
