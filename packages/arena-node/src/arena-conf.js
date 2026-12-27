// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ARENA.CONF: EVERY SETTING OF AN INSTALLED NODE IN ONE FILE (2026-10-19: "Every setting must be in a config file
// arena.conf not in some PARAMETER env vars. the installer writes that config file"). The file is `key=value` lines, `#` comments, as
// bitcoin.conf; the node's services start from it alone (src/run.js <home>/arena.conf) - no environment file, no command line to edit.
//
// Inside, the seat still reads its settings as ARENA_* variables (63 of them, read across its modules): run.js puts each key there
// before the seat loads - `foo_bar` is ARENA_FOO_BAR - so every setting the seat knows can be written here, the known ones below with
// their meaning. Three name the seat's port in the variable: public_url (ARENA_WSS_<port>), guardian_endpoint and
// guardian_next_endpoint (ARENA_GUARDIAN_ENDPOINT_<port>, ARENA_GUARDIAN_NEXT_ENDPOINT_<port>). `port` and `database` are the seat's
// port and store.

/** The settings an installed node uses, in the order the file lists them, each with its meaning. */
export const CONF_KEYS = Object.freeze([
  ['network', 'the chain the node plays on (testnet4)'],
  ['port', 'the seat\'s local port'],
  ['database', 'the seat\'s store (its keys, rounds, census)'],
  ['bind', 'the address the seat listens on: 127.0.0.1 behind a tunnel, 0.0.0.0 for a direct node'],
  ['public_url', 'the node\'s public https address, as it names itself'],
  ['roles', 'what the node does: verify, settlement, custody, liquidity'],
  ['instance', 'a second node on this machine: its name (bitcoinarena-<instance>, its services named apart)'],
  ['port_offset', 'a second node on this machine: added to every port'],
  // kanban #3971 (spec §25A.6): a list, read in order with fall-through; the first is the operator's own Core (its wallet, its guardian)
  ['bitcoind_url', 'the chain: Bitcoin Core\'s RPC, or the chain bridge in Electrum mode; several comma-separated, the own Core first: a source that does not answer is passed over for the next'],
  ['bitcoind_cookie', 'the chain\'s RPC cookie file; one per bitcoind_url source in the same order, or one for all'],
  ['apps', 'the app plugins the seat loads'],
  ['plugins_dir', 'where installed plugins are kept'],
  ['donation_network', 'the network whose donation set the node pays'],
  ['close_at_end', '1: rounds are closed when they end'],
  ['seating', '1 (the default): the node reserves its seat in every round it is drawn for (§5A.7); 0 takes it out of every seating'],
  ['gateway_port', 'custody: the Lightning gateway\'s local port (the seat carries <public_url>/gateway/ to it)'],
  ['gateway_claim_file', 'custody: the gateway seat\'s claim'],
  ['founding', 'custody: 1 = the guardian starts in setup mode, ready to found a federation'],
  ['fedimintd', 'custody: the guardian program'],
  ['fedimint_cli', 'custody: the guardian\'s command-line client'],
  ['stake_lock_bin', 'the stake lock tool: what the node reads a round\'s locks with (kanban #824)'],
  ['federation_client_dir', 'the node\'s own federation client; other federations are joined beside it'],
  ['fedimint_ram', 'custody: 1 = the guardian\'s database in RAM (Linux /dev/shm), a snapshot on disk every minute (more than 5 nodes on a machine)'],
  ['guardian_endpoint', 'custody: the guardian\'s public websocket (<public_url>/guardian)'],
  ['liquidity_claim_file', 'liquidity: the provider\'s claim'],
  ['liquidity_provider_url', 'liquidity: the provider service\'s local address'],
  ['auto_update', '1 (default): the node updates itself to a newer release of the publisher it follows (release-publishers.json); 0: only by hand (bitcoinarena update)'],
  // kanban #3929 (spec §27A.10): whose releases this node takes, and how far it says it can go
  ['release_publishers', 'the trusted release publishers list (default <home>/release-publishers.json): each a key set, one followed for automatic updates; edited on the owner page'],
  ['advertise_up_to', 'the highest protocol version the node lists in its advertisement (default: every version the software speaks); running new software is not a yes to its rules'],
  // kanban #3969 (spec §24C.2, §25A.7): the frontend directory of the release, served at /app/<bundle id>/ for the checks
  ['app_dir', 'the frontend bundle this node holds (default: the release\'s app/): PAGE-SHA256SUMS and the files it lists, served at /app/<bundle id>/ for the page checks'],
  // kanban #3996 (spec §24C.2, §24C.3): what differs per node, served as data at /app-config.json (never in a listed file)
  ['operator_name', 'the name this node\'s /app-config.json gives its operator (a label shown as data; at most 64 characters)'],
  ['checker_url', 'the https copy of the checker (verify.html#check) this node\'s page embeds, named in its /app-config.json (default: the main place\'s, https://arena-verify.github.io/verify.html#check)'],
  // kanban #3996 ruling 12080 Q6 (spec §0A.8): the payout key the app names as the entry's frontend_pk
  ['frontend_pk', 'the 33-byte payout key (66 hex) this node\'s /app-config.json names as frontend_pk, paid the bringing site\'s share of the nodes\' fee (default: the key this node\'s own fee share is paid to; none: no frontend is named)'],
  ['latest_url', 'a test update channel: a signed latest.json on https://testnet.bitcoinarena.io/ (empty: the production release)'],
  // kanban #693, 2026-10-26: "add a --debug and --verbose flag that shows more info on what its doing, what is going wrong etc"
  ['log_level', 'how much the node\'s services log: info (default), verbose (each step), debug (and the insides); from their next start'],
  // kanban #702, 2026-10-26: "The round runners must be an integrated part of the node"
  ['duty_post', 'posting the day\'s rounds when this node is on duty: auto (default: while its Bitcoin Core wallet holds confirmed coins), on, off'],
  ['duty_wallet', 'the Bitcoin Core wallet the rounds are paid from (empty: the only wallet loaded)'],
  ['duty_fee_rate', 'the fee rate a day\'s posting is sent at, sat/vB (default 2)'],
  // kanban #3932 (spec ruling 2026-11-28): stepping out by itself when the network cannot reach the node
  ['auto_step_out', '0 (default): an unreachable node is only warned on the owner page; 1: it posts serving = false after 6 h of failed outside checks from 3 peers of 2 operators, and serving = true after 1 h of passes (at most one of each a day)'],
  // kanban #3934: a peer not reached directly is dialed through another egress
  ['fallback_proxies', 'relay,auto (default): a peer this node cannot connect to directly is reached through other census nodes, then through a local Cloudflare WARP proxy or Tor if one runs here; or name one: warp://, tor://, socks5:// or socks5ip://host:port (bitcoinarena fallback sets one up); norelay; off: direct only'],
  ['egress_relay', '1 (default): this node carries such calls for other nodes, only to census nodes\' public addresses, rate-limited; 0: it does not'],
  // kanban #3994 (ruling 12028 Q5): the sync service, on by default in 2.0; off has no consequence for the node (no role, nothing drawn by it)
  ['sync', '1 (default): this node keeps encrypted wallet backups for players (it cannot read them; §24C.1); 0: it does not'],
  ['duty_max_fee_rate', 'the most a posting\'s fee is raised to when it is still unconfirmed near its committee time, sat/vB (default 8)'],
]);
const KNOWN = new Set(CONF_KEYS.map(([k]) => k));
const PORT_NAMED = Object.freeze({ public_url: 'ARENA_WSS_', guardian_endpoint: 'ARENA_GUARDIAN_ENDPOINT_', guardian_next_endpoint: 'ARENA_GUARDIAN_NEXT_ENDPOINT_' });
const KEY = /^[a-z][a-z0-9_]*$/;

/** The file read: { values: { key: value }, errors: [line: why] }. A later line of a key wins, as in bitcoin.conf. */
export function parseConf(text) {
  const values = {}; const errors = [];
  String(text || '').split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const eq = line.indexOf('=');
    if (eq < 0) { errors.push(`line ${i + 1}: "${line.slice(0, 40)}" is no key=value`); return; }
    const key = line.slice(0, eq).trim().toLowerCase(); const value = line.slice(eq + 1).trim();
    if (!KEY.test(key)) { errors.push(`line ${i + 1}: "${key}" is no setting name (a-z, 0-9, _)`); return; }
    values[key] = value;
  });
  return { values, errors };
}

/** The keys a file holds that this release does not list (each still reaches the seat as ARENA_<KEY>). */
// KEYS THAT TOOK A NEW NAME (kanban #569, 2026-10-21: "Rename it so apps in the code and envs"): an update rewrites them once in
// an installed node's arena.conf (arena-installer/src/update.js) - the seat reads only the new name
export const RENAMED_KEYS = Object.freeze({ games: 'apps' });
/** arena.conf's text with every renamed key written under its new name (the rest of the file as it was). */
export const renameKeys = (text) => String(text).replace(/^(\s*)([a-z_]+)(\s*=)/gm, (m, lead, k, eq) => (RENAMED_KEYS[k] ? `${lead}${RENAMED_KEYS[k]}${eq}` : m));
/** Settings read from an older release's environment, their renamed keys under the new name. */
export const renameValues = (values) => Object.fromEntries(Object.entries(values).map(([k, v]) => [RENAMED_KEYS[k] || k, v]));
export const unknownKeys = (values) => Object.keys(values).filter((k) => !KNOWN.has(k) && !PORT_NAMED[k]);

/** What the seat starts with: { port, database, env } - env the ARENA_* variables of every other key. */
export function confToRun(values, { home = '.' } = {}) {
  const port = Number(values.port || 8470);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`arena.conf: port=${values.port} is no port`);
  const database = values.database || `${home}/node.db`;
  const env = {};
  for (const [k, v] of Object.entries(values)) {
    if (k === 'port' || k === 'database') continue;
    env[PORT_NAMED[k] ? `${PORT_NAMED[k]}${port}` : `ARENA_${k.toUpperCase()}`] = v;
  }
  // SEATING ON UNLESS THE FILE SAYS OTHERWISE (kanban #792, measured 2026-10-30 01:1xZ: two installed 2026.1.9.17 nodes answered 404
  // "no such door" at every seating door - the seat seats only with ARENA_SEATING=1, which no installer wrote - yet the census drew
  // them into rounds, a slot never present). A file written before this release has no `seating` line and is seated from its update.
  if (!('seating' in values)) env.ARENA_SEATING = '1';
  // THE NETWORK OF A FILE THAT NAMES ONLY ITS CHAIN (kanban #5012): a seat with none named refuses to start, and `network` says it
  if (!values.donation_network && values.network) env.ARENA_DONATION_NETWORK = values.network;
  return { port, database, env };
}

/** An older node's node.env (ARENA_*=value) as arena.conf values, with the seat's port and store (migration). */
export function envToConfValues(envText, { port, database }) {
  const values = { port: String(port), database };
  for (const raw of String(envText || '').split(/\r?\n/)) {
    const m = /^\s*(ARENA_[A-Z0-9_]+)=(.*)$/.exec(raw);
    if (!m) continue;
    const named = Object.entries(PORT_NAMED).find(([, pre]) => m[1] === `${pre}${port}`);
    values[named ? named[0] : m[1].slice(6).toLowerCase()] = m[2].trim();
  }
  return values;
}

/** The file's text: the known settings in order, each under its meaning, then any other. `eol` '\r\n' on Windows. */
export function formatConf(values, { eol = '\n', header = 'written by the installer' } = {}) {
  // one line per value, as setInConf (kanban #4874, prepub K-18): a CR or LF in a value would write settings of its own
  for (const [k, v] of Object.entries(values || {})) if (v !== undefined && v !== null && /[\r\n]/.test(String(v))) throw new Error(`${k}: a setting is one line`);
  const lines = [`# The Arena node's settings (${header}). Change one with: bitcoinarena config set <key> <value>, then: bitcoinarena restart`,
    '# One key=value per line. A key left out takes the node\'s default.', ''];
  for (const [k, what] of CONF_KEYS) if (values[k] !== undefined && values[k] !== null && values[k] !== '') lines.push(`# ${what}`, `${k}=${values[k]}`);
  const rest = Object.keys(values).filter((k) => !KNOWN.has(k) && values[k] !== undefined && values[k] !== null && values[k] !== '');
  if (rest.length) lines.push('', '# other settings (each is ARENA_<KEY> to the seat)', ...rest.map((k) => `${k}=${values[k]}`));
  return lines.join(eol) + eol;
}

/** `key` set to `value` in the file's text, keeping every other line and comment; a new key is added at the end. */
export function setInConf(text, key, value, { eol = /\r\n/.test(String(text)) ? '\r\n' : '\n' } = {}) {
  if (!KEY.test(key)) throw new Error(`"${key}" is no setting name (a-z, 0-9, _)`);
  if (/[\r\n]/.test(String(value))) throw new Error('a setting is one line');
  const lines = String(text || '').split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  let found = false;
  const out = lines.map((l) => { const m = /^\s*([a-z][a-z0-9_]*)\s*=/i.exec(l); if (m && m[1].toLowerCase() === key) { found = true; return `${key}=${value}`; } return l; });
  if (!found) { const what = CONF_KEYS.find(([k]) => k === key); if (what) out.push(`# ${what[1]}`); out.push(`${key}=${value}`); }
  return out.join(eol) + eol;
}

/** `key` taken out of the file's text (its line; the comment line above it when it is that key's meaning). */
export function unsetInConf(text, key) {
  const eol = /\r\n/.test(String(text)) ? '\r\n' : '\n';
  const lines = String(text || '').split(/\r?\n/);
  const what = (CONF_KEYS.find(([k]) => k === key) || [])[1];
  const out = [];
  for (const l of lines) {
    const m = /^\s*([a-z][a-z0-9_]*)\s*=/i.exec(l);
    if (m && m[1].toLowerCase() === key) { if (what && out[out.length - 1] === `# ${what}`) out.pop(); continue; }
    out.push(l);
  }
  return out.join(eol);
}
