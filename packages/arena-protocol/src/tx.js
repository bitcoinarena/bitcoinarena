// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A Bitcoin transaction, read far enough to find an endpoint in it.
//
// Section 25.1 puts discovery in the funding transaction itself: the body of
// the advertisement rides in the witness, and the bond output commits to
// `H(NodeAdvertisement)`. That is what makes discovery need no directory - but
// only if the commitment is READ OUT OF THE TRANSACTION. Handed in beside it,
// a commitment is worth nothing: whoever hands over the advertisement hands
// over the hash of the advertisement they wanted, and every check passes.
//
// So the txid is COMPUTED here, never accepted. It is the double hash of the
// transaction without its marker, flag and witness - the one number a page
// cannot choose without changing the bytes it is derived from - and it is what
// the merkle proof must then be about.
//
// NOTHING HERE IS BITCOIN CONSENSUS. No script is executed, no signature is
// checked, no amount is summed. It parses a serialization and answers two
// questions: what is this transaction called, and what does it commit to.
import { sha256bytes } from './sha256.js';
import { signedAdvertEnds } from './advert.js';

/** Bitcoin hashes twice, everywhere. */
export const hash256 = (bytes) => sha256bytes(sha256bytes(bytes));

/** OP_RETURN: the opcode that makes an output a commitment rather than money. */
export const OP_RETURN = 0x6a;

function need(bytes, at, n, what) {
  if (at + n > bytes.length)
    throw new Error(`the transaction ends inside its ${what}`);
  return at + n;
}

/**
 * Bitcoin's variable-length integer.
 *
 * Refuses the long forms of a short number. A parser that accepted `fd0100`
 * for 1 would give two byte strings the same meaning, and the txid is a hash
 * OF the bytes - two spellings would be two names for one transaction.
 */
export function readVarint(bytes, at) {
  need(bytes, at, 1, 'length');
  const first = bytes[at];
  if (first < 0xfd) return { value: first, next: at + 1 };
  if (first === 0xfd) {
    need(bytes, at, 3, 'length');
    const v = bytes[at + 1] | (bytes[at + 2] << 8);
    if (v < 0xfd) throw new Error('a length is written longer than it needs to be');
    return { value: v, next: at + 3 };
  }
  if (first === 0xfe) {
    need(bytes, at, 5, 'length');
    const v = (bytes[at + 1] | (bytes[at + 2] << 8) | (bytes[at + 3] << 16)
      | (bytes[at + 4] << 24)) >>> 0;
    if (v <= 0xffff) throw new Error('a length is written longer than it needs to be');
    return { value: v, next: at + 5 };
  }
  // 0xff is eight bytes. A transaction that large does not exist and a length
  // past what an array can hold is refused rather than truncated.
  throw new Error('a length larger than this parser will read');
}

// VIEWS, NOT COPIES (kanban #3236, a heap snapshot of a seat: 74,118 kept parses, 388 MB - every script, witness item and previous txid
// its own copied buffer). A parse's byte fields are views of the raw transaction: nothing writes them or the raw bytes in place (a raw is
// a view of its block's bytes, splitBlock - kanban #3238), and a kept parse is kept with its raw anyway (census.js parsedKept).
function readSlice(bytes, at, what) {
  const { value, next } = readVarint(bytes, at);
  const end = need(bytes, next, value, what);
  return { bytes: bytes.subarray(next, end), next: end };
}

// ONE PARSE PER RAW TRANSACTION, SHARED BY EVERY READER OF THE SAME BLOCKS (kanban #4063, measured 2026-12-02 on a live seat's chain: the
// census of one height parsed every transaction of its ~8,300-block view again in newestUpdates, and a posted series derives seven such
// censuses - 115 s of processor a posting on a test seat, the loop held ~2 min). Kept with the raw bytes (a WeakMap: they go with the
// block); the same bytes parse to the same transaction, so a kept parse is the parse. Nothing writes a parse or its raw in place.
const PARSED_KEPT = new WeakMap();
export function parseTransactionKept(raw) {
  if (!(raw instanceof Uint8Array)) return parseTransaction(raw);
  let tx = PARSED_KEPT.get(raw);
  if (!tx) { tx = parseTransaction(raw); PARSED_KEPT.set(raw, tx); }
  return tx;
}

// AN ANSWER ABOUT ONE BLOCK'S TRANSACTIONS, KEPT WITH ITS LIST (kanban #4063): a pure reading of a block's transactions (its merkle root, the
// bonds it pays the marker for, the advertisement updates it carries) is read once per list object, under a name (`slot`). Kept only while the
// list holds the very raws it was read from (same length, each the same object), so a list changed in place is read again.
const BLOCK_KEPT = new WeakMap();
export function keptForBlock(transactions, slot, compute) {
  if (!Array.isArray(transactions)) return compute();
  let k = BLOCK_KEPT.get(transactions);
  if (!k || k.raws.length !== transactions.length || k.raws.some((r, i) => r !== transactions[i])) {
    k = { raws: transactions.slice(), slots: new Map() };
    BLOCK_KEPT.set(transactions, k);
  }
  if (!k.slots.has(slot)) k.slots.set(slot, compute());
  return k.slots.get(slot);
}

/**
 * Parses a transaction and computes its txid.
 *
 * The txid covers version, inputs, outputs and locktime and NOT the witness -
 * that is what segwit is - so a body carried in the witness is not committed
 * to by the name of the transaction. It is committed to by an output, and
 * `commitmentsOf` is where that is read. Both halves are needed and neither is
 * enough: the witness says what the advertisement is, the output says that
 * this transaction meant it.
 */
export function parseTransaction(raw) {
  if (!(raw instanceof Uint8Array) || raw.length < 10)
    throw new Error(`a transaction is more than ${raw && raw.length} bytes`);

  let at = need(raw, 0, 4, 'version');
  const version = (raw[0] | (raw[1] << 8) | (raw[2] << 16) | (raw[3] << 24)) >>> 0;

  const segwit = raw[4] === 0x00 && raw[5] === 0x01;
  if (segwit) at += 2;
  const bodyFrom = at;

  const ins = readVarint(raw, at);
  if (ins.value === 0) throw new Error('a transaction with no inputs');
  at = ins.next;
  const inputs = [];
  for (let i = 0; i < ins.value; i++) {
    const end = need(raw, at, 36, 'outpoint');
    const previousTxid = raw.subarray(at, at + 32);
    const previousVout = (raw[at + 32] | (raw[at + 33] << 8)
      | (raw[at + 34] << 16) | (raw[at + 35] << 24)) >>> 0;
    const script = readSlice(raw, end, 'input script');
    at = need(raw, script.next, 4, 'sequence');
    const sequence = (raw[script.next] | (raw[script.next + 1] << 8)
      | (raw[script.next + 2] << 16) | (raw[script.next + 3] << 24)) >>> 0;
    inputs.push({ previousTxid, previousVout, script: script.bytes, sequence });
  }

  const outs = readVarint(raw, at);
  at = outs.next;
  const outputs = [];
  for (let i = 0; i < outs.value; i++) {
    const end = need(raw, at, 8, 'value');
    let value = 0n;
    for (let b = 7; b >= 0; b--) value = (value << 8n) | BigInt(raw[at + b]);
    const script = readSlice(raw, end, 'output script');
    at = script.next;
    outputs.push({ value, script: script.bytes });
  }
  const bodyTo = at;

  // THE WITNESS CHECKED NOW, ITS ITEMS MADE WHEN READ (kanban #5527, live-object sampling of an isolated copy of a testnet4 seat: the kept parse
  // of every transaction of every block a census reads - parseTransactionKept, shared by all readers since #4063 - was 485 of the 789 MB the
  // seat held after 10 min; an inscription's witness alone is hundreds of item views). The witness is walked here exactly as before, so a
  // transaction whose witness does not parse still throws here; the stacks of views are built on the first read of `witnesses` and kept.
  const witnessAt = at;
  if (segwit) {
    for (let i = 0; i < inputs.length; i++) {
      const items = readVarint(raw, at);
      at = items.next;
      for (let k = 0; k < items.value; k++) {
        const item = readVarint(raw, at);
        at = need(raw, item.next, item.value, 'witness item');
      }
    }
  }

  const end = need(raw, at, 4, 'locktime');
  const locktime = (raw[at] | (raw[at + 1] << 8) | (raw[at + 2] << 16)
    | (raw[at + 3] << 24)) >>> 0;
  if (end !== raw.length)
    throw new Error(`${raw.length - end} bytes left over after the transaction`);

  // The name of the transaction: the same bytes with the witness taken out.
  const stripped = new Uint8Array(4 + (bodyTo - bodyFrom) + 4);
  stripped.set(raw.subarray(0, 4), 0);
  stripped.set(raw.subarray(bodyFrom, bodyTo), 4);
  stripped.set(raw.subarray(at, at + 4), 4 + (bodyTo - bodyFrom));

  const tx = { version, segwit, inputs, outputs, witnesses: undefined, locktime, txid: hash256(stripped) };
  if (segwit) WITNESS_AT.set(tx, { raw, at: witnessAt, count: inputs.length });
  Object.defineProperty(tx, 'witnesses', {
    enumerable: true, configurable: true,
    get() { WITNESS_AT.delete(tx); const w = witnessesAt(raw, witnessAt, segwit ? inputs.length : 0); Object.defineProperty(tx, 'witnesses', { value: w, enumerable: true, writable: true, configurable: true }); return w; },
    set(v) { WITNESS_AT.delete(tx); Object.defineProperty(tx, 'witnesses', { value: v, enumerable: true, writable: true, configurable: true }); },
  });
  return tx;
}

// where a parse's witness begins in its raw bytes, while its stacks were not made: witnessRunsOf reads it there
const WITNESS_AT = new WeakMap();
/** The witness stacks of `count` inputs from `at` (already checked by parseTransaction): views of the raw bytes. */
function witnessesAt(raw, at, count) {
  const witnesses = [];
  for (let i = 0; i < count; i++) {
    const items = readVarint(raw, at);
    at = items.next;
    const stack = [];
    for (let k = 0; k < items.value; k++) {
      const item = readSlice(raw, at, 'witness item');
      at = item.next;
      stack.push(item.bytes);
    }
    witnesses.push(stack);
  }
  return witnesses;
}

/**
 * What the outputs commit to: the data push of every `OP_RETURN`.
 *
 * A bond output commits to `H(NodeAdvertisement)` "either in an OP_RETURN
 * output of the funding transaction or in the taproot script path" (5A.2).
 * Only the first form is readable from the transaction alone - a taproot
 * script path is invisible until it is spent - so that is the one discovery
 * can use, and a bond whose commitment is only in the script path is not
 * findable by this. It is not refused here; it is simply not present.
 */
export function commitmentsOf(tx) {
  const out = [];
  for (const o of tx.outputs) {
    const s = o.script;
    if (s.length < 2 || s[0] !== OP_RETURN) continue;
    const op = s[1];
    let from = 2;
    let n = 0;
    if (op >= 1 && op <= 75) n = op;
    else if (op === 0x4c && s.length >= 3) { n = s[2]; from = 3; }
    else if (op === 0x4d && s.length >= 4) { n = s[2] | (s[3] << 8); from = 4; }
    else continue;
    if (from + n !== s.length) continue;     // a push that does not fill the script
    out.push(s.slice(from, from + n));
  }
  return out;
}

/** Whether a 32-byte id is among these commitments: a function of the id, the commitments looked up once. */
export function committedIds(commitments) {
  const key = (x) => String.fromCharCode.apply(null, x), ids = new Set();
  for (const c of commitments) if (c.length === 32) ids.add(key(c));
  return (id) => ids.has(key(id));
}

/** Every witness item of every input, flattened - a place to look, not a claim. */
export function witnessItemsOf(tx) {
  const out = [];
  for (const stack of tx.witnesses) for (const item of stack) out.push(item);
  return out;
}

/** The witness stacks of a transaction, each as its items' bytes joined and the offset each item ends at; items of no bytes are left out. */
function joinedStacks(tx) {
  const at0 = WITNESS_AT.get(tx);
  if (!at0) return [...tx.witnesses].map((stack) => {
    const items = stack.filter((x) => x.length), ends = []; let n = 0;
    for (const x of items) ends.push(n += x.length);
    const joined = new Uint8Array(n); items.forEach((x, k) => joined.set(x, ends[k] - x.length));
    return { joined, ends };
  });
  const { raw, count } = at0, out = []; let at = at0.at;
  for (let i = 0; i < count; i++) {
    const items = readVarint(raw, at), first = items.next, ends = []; let n = 0;
    at = first;
    for (let k = 0; k < items.value; k++) { const item = readVarint(raw, at); at = item.next + item.value; if (item.value) ends.push(n += item.value); }
    const joined = new Uint8Array(n); let p = first, to = 0;
    for (let k = 0; k < items.value; k++) { const item = readVarint(raw, p); p = item.next + item.value; if (item.value) { joined.set(raw.subarray(item.next, p), to); to += item.value; } }
    out.push({ joined, ends });
  }
  return out;
}
const has = (sorted, x) => { let lo = 0, hi = sorted.length - 1; while (lo <= hi) { const m = (lo + hi) >> 1; if (sorted[m] === x) return true; if (sorted[m] < x) lo = m + 1; else hi = m - 1; } return false; };

/**
 * EVERY PLACE IN THE WITNESS A SIGNED ADVERTISEMENT CAN STAND, one after the other: single items, then runs of consecutive items of one stack, joined.
 *
 * A signed advertisement is 266 bytes (`arena-protocol/tools/advert-layout.mjs`) and Bitcoin Core holds a
 * tapscript witness stack item to 80 - measured on a real node, the bond was refused
 * `bad-witness-nonstandard` with the stack [64 sig, 266 body, 35 script, 33 control]. So §5A.2's body
 * travels in pieces of at most 80 bytes with an `OP_DROP` each, and a reader that only looked at single
 * items would see four fragments and no advertisement at all.
 *
 * Single items come FIRST, stack by stack, so a one-item body - every bond posted before this - is found first; then the runs, by the item they
 * begin at and then by length. A run is handed out only where its bytes can be a signed advertisement of either layout (advert.js signedAdvertEnds:
 * its header says where it ends); the reader decodes it, and believes it only if its `advertId` matches a commitment in the transaction's own
 * outputs. Bytes neither decoder can read are not handed out, nor are the same bytes twice in a row for an item of no bytes beside them.
 *
 * THE RUNS OF ONE TRANSACTION TOGETHER ARE BOUNDED, by its bytes alone, so every reader stops at the same run. A transaction whose every run of consecutive
 * items, joined, comes to at most PLAIN_BYTES_MOST is read to its end. In a larger one each run handed out counts its bytes and RUN_COST, up to
 * RUN_BYTES_TIMES times the witness bytes and RUN_BYTES_LEAST.
 */
export const PLAIN_BYTES_MOST = 2 ** 31;
export const RUN_BYTES_TIMES = 32;
export const RUN_BYTES_LEAST = 65536;
export const RUN_COST = 512;
export function* witnessRunsOf(tx) {
  const stacks = joinedStacks(tx);
  let most = RUN_BYTES_LEAST, plain = 0;
  for (const { joined, ends } of stacks) {
    most += RUN_BYTES_TIMES * joined.length;
    for (let k = 0, from = 0; k < ends.length && plain <= PLAIN_BYTES_MOST; from = ends[k], k++) plain += (ends[k] - from) * (k + 1) * (ends.length - k);   // the runs item k is in
    for (let k = 0, from = 0; k < ends.length; from = ends[k], k++)
      if (signedAdvertEnds(joined, from, ends[k]).includes(ends[k])) yield joined.slice(from, ends[k]);
  }
  for (const { joined, ends } of stacks) for (let k = 0, from = 0; k < ends.length - 1; from = ends[k], k++)
    for (const end of signedAdvertEnds(joined, from)) {
      if (end <= ends[k] || !has(ends, end)) continue;
      if (plain > PLAIN_BYTES_MOST && (most -= end - from + RUN_COST) < 0) return;
      yield joined.slice(from, end);
    }
}

/**
 * THE MERKLE ROOT OF A BLOCK'S TRANSACTIONS, Bitcoin's way.
 *
 * An odd level DUPLICATES the last hash here, which is exactly the rule the
 * census refuses to use - `merkleRoot` in `census.js` promotes instead, and
 * says why: duplication is CVE-2012-2459 and lets two leaf sets share a root.
 *
 * This one has no such freedom. It is not a construction of ours, it is a
 * question about a block that already exists, and the only useful answer is
 * the one Bitcoin's own header agrees with. Getting it "right" here would
 * simply fail to match every real block.
 */
export function blockMerkleRoot(txids) {
  if (!txids.length) throw new Error('a block has at least a coinbase');
  let level = txids;
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i];
      const right = i + 1 < level.length ? level[i + 1] : level[i];
      const pair = new Uint8Array(64);
      pair.set(left, 0);
      pair.set(right, 32);
      next.push(hash256(pair));
    }
    level = next;
  }
  return level[0];
}
