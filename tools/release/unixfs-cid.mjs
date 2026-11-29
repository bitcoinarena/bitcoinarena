// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE IPFS ADDRESS OF A RELEASE'S PAGE DIRECTORY (kanban #3996, spec §24C.4: "Its address is the directory's CID (CIDv1, base32)").
// The CID `ipfs add -r --cid-version=1` gives the directory, computed here without an IPFS program: UnixFS with its defaults - files cut
// into 262144-byte chunks, each chunk a raw block (CIDv1 implies raw leaves), a file of one chunk is that raw block, a longer file a
// balanced tree of dag-pb nodes of at most 174 links; a directory a dag-pb node whose links are sorted by name. SHA-256 everywhere.
// Held to the IPFS reference implementation (kubo) by tools/release/test/unixfs-cid-3996.test.js (vectors measured with kubo).
import { createHash } from 'node:crypto';

export const CHUNK = 262144;
export const LINKS_PER_NODE = 174;
const RAW = 0x55, DAG_PB = 0x70;

const varint = (n) => {
  const out = [];
  let v = BigInt(n);
  do { let b = Number(v & 0x7fn); v >>= 7n; if (v) b |= 0x80; out.push(b); } while (v);
  return Buffer.from(out);
};
const field = (no, wire) => varint((no << 3) | wire);
const bytesField = (no, b) => Buffer.concat([field(no, 2), varint(b.length), b]);
const intField = (no, n) => Buffer.concat([field(no, 0), varint(n)]);
const sha = (b) => createHash('sha256').update(b).digest();

/** The CID's bytes: version 1, the codec, the SHA-256 multihash. */
const cidBytes = (codec, block) => Buffer.concat([Buffer.from([0x01]), varint(codec), Buffer.from([0x12, 0x20]), sha(block)]);

const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
/** CIDv1 in its usual text: multibase "b", RFC 4648 base32, lower case, no padding. */
export function cidText(bytes) {
  let bits = 0, value = 0, out = 'b';
  for (const b of bytes) { value = (value << 8) | b; bits += 8; while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; } value &= (1 << bits) - 1; }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

/** UnixFS Data (protobuf): Type, then filesize and each child's file size for a file node; Type only for a directory. */
const unixfsFile = (size, blocksizes) => Buffer.concat([intField(1, 2), intField(3, size), ...blocksizes.map((s) => intField(4, s))]);
const UNIXFS_DIR = intField(1, 1);

/** A dag-pb node: its links first (Hash, Name, Tsize), then Data - the canonical order. */
const pbNode = (links, data) => Buffer.concat([
  ...links.map((l) => bytesField(2, Buffer.concat([bytesField(1, l.cid), bytesField(2, Buffer.from(l.name, 'utf8')), intField(3, l.tsize)]))),
  bytesField(1, data)]);

/** A node of the tree: { cid (bytes), tsize (the block's bytes and all below it), size (the file bytes it holds) }. */
function fileNode(bytes) {
  if (bytes.length <= CHUNK) return { cid: cidBytes(RAW, bytes), tsize: bytes.length, size: bytes.length };
  let level = [];
  for (let at = 0; at < bytes.length; at += CHUNK) { const c = bytes.subarray(at, at + CHUNK); level.push({ cid: cidBytes(RAW, c), tsize: c.length, size: c.length }); }
  // balanced: each layer groups the one below in runs of 174, left to right, until one node is left
  while (level.length > 1) {
    const up = [];
    for (let i = 0; i < level.length; i += LINKS_PER_NODE) {
      const kids = level.slice(i, i + LINKS_PER_NODE);
      const size = kids.reduce((s, k) => s + k.size, 0);
      const block = pbNode(kids.map((k) => ({ cid: k.cid, name: '', tsize: k.tsize })), unixfsFile(size, kids.map((k) => k.size)));
      up.push({ cid: cidBytes(DAG_PB, block), tsize: block.length + kids.reduce((s, k) => s + k.tsize, 0), size });
    }
    level = up;
  }
  return level[0];
}

/** The CID of one file's bytes as `ipfs add --cid-version=1` gives it. */
export const fileCid = (bytes) => cidText(fileNode(Buffer.from(bytes)).cid);

/**
 * The CID of a directory given as { 'path/in/it': bytes }: every file at its path, the folders between made as directories. Answers
 * { cid, dirs: { 'folder path' ('' the root): cid } }.
 */
export function directoryCid(files) {
  const root = { kids: new Map() };
  for (const [path, bytes] of Object.entries(files)) {
    const parts = path.split('/');
    if (parts.some((p) => !p || p === '.' || p === '..')) throw new Error(`${JSON.stringify(path)} is not a path in a directory`);
    let d = root;
    for (const p of parts.slice(0, -1)) {
      let n = d.kids.get(p);
      if (!n) { n = { kids: new Map() }; d.kids.set(p, n); }
      if (!n.kids) throw new Error(`${path}: ${p} is a file and a folder`);
      d = n;
    }
    const name = parts[parts.length - 1];
    if (d.kids.has(name)) throw new Error(`${path} is named twice`);
    d.kids.set(name, { bytes: Buffer.from(bytes) });
  }
  const dirs = {};
  const walk = (d, at) => {
    const names = [...d.kids.keys()].sort((a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')));
    const links = names.map((name) => {
      const k = d.kids.get(name);
      const n = k.kids ? walk(k, at ? `${at}/${name}` : name) : fileNode(k.bytes);
      return { cid: n.cid, name, tsize: n.tsize };
    });
    // kubo shards a directory into a HAMT once its links' names and CIDs pass 256 KiB; a page directory never comes near that
    if (links.reduce((s, l) => s + Buffer.byteLength(l.name) + l.cid.length, 0) > CHUNK) throw new Error(`${at || 'the root'} has too many entries for a plain directory`);
    const block = pbNode(links, UNIXFS_DIR);
    const node = { cid: cidBytes(DAG_PB, block), tsize: block.length + links.reduce((s, l) => s + l.tsize, 0) };
    dirs[at] = cidText(node.cid);
    return node;
  };
  const top = walk(root, '');
  return { cid: cidText(top.cid), dirs };
}
