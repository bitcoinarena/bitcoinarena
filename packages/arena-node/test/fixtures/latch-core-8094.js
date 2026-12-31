// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE COUNTER'S CORE (test/cores/counter.js registers it): a file of its own and nothing else, as a node runs a core - in
// its sandbox, importing no module of the node's (spec §0A.6).
// sha256 of a string's UTF-8 bytes, as hex, in the language alone: a core runs in a sandbox with no node:crypto (§0A.6)
const K = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01,
  0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
  0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70,
  0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];
function sha256hex(text) {
  const msg = Array.from(unescape(encodeURIComponent(text)), (c) => c.charCodeAt(0));
  const bits = msg.length * 8;
  msg.push(0x80);
  while (msg.length % 64 !== 56) msg.push(0);
  for (let i = 7; i >= 0; i--) msg.push(i >= 4 ? 0 : (bits >>> (i * 8)) & 0xff);
  const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const W = new Array(64);
  const r = (x, n) => (x >>> n) | (x << (32 - n));
  for (let o = 0; o < msg.length; o += 64) {
    for (let t = 0; t < 16; t++) W[t] = (msg[o + 4 * t] << 24) | (msg[o + 4 * t + 1] << 16) | (msg[o + 4 * t + 2] << 8) | msg[o + 4 * t + 3];
    for (let t = 16; t < 64; t++) {
      const s0 = r(W[t - 15], 7) ^ r(W[t - 15], 18) ^ (W[t - 15] >>> 3);
      const s1 = r(W[t - 2], 17) ^ r(W[t - 2], 19) ^ (W[t - 2] >>> 10);
      W[t] = (W[t - 16] + s0 + W[t - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let t = 0; t < 64; t++) {
      const t1 = (h + (r(e, 6) ^ r(e, 11) ^ r(e, 25)) + ((e & f) ^ (~e & g)) + K[t] + W[t]) | 0;
      const t2 = ((r(a, 2) ^ r(a, 13) ^ r(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
    H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
  }
  return H.map((x) => (x >>> 0).toString(16).padStart(8, '0')).join('');
}

// LATCH: the run is over at tick 600 (config.end) as in Next Block's gate.js: outcome and exposure are kept from then on, ticks go on being stepped.
// The score is taken live from the kept exposure and the cargo, as src/adapter.js does it: a load counts whenever it lands.
export const CORE = Object.freeze({
  name: 'latch (over at 600)',
  runTicks: (config = {}) => config.ticks ?? 120,
  INPUT_WORDS: 5,
  start: (seedWord, config = {}) => ({ exposure: 0, ticks: 0, state: 0, cargo: 0, end: config.end ?? 600, length: config.ticks ?? 120 }),
  eventsOf: (ev = {}) => { const loads = (ev && ev.loads) || []; return { count: { liquidations: 0, loads: loads.length }, before(st, t) { for (const l of loads) if (Number(l.tick) === t) st.cargo += 1000; } }; },
  step(st, w) {
    st.ticks++;
    if (st.state) return;
    st.exposure = (st.exposure + (w[0] >> 16)) | 0;
    if (st.ticks >= st.end) st.state = 1;
  },
  stateHash: (st) => sha256hex(`latch:${st.exposure}:${st.ticks}:${st.state}:${st.cargo}`),
  result: (st) => ({ outcome: st.state ? 'DELIVERED' : st.ticks >= st.length ? 'FAILED' : null, score: st.exposure + st.cargo, heat: 0 }),
  picture: (st) => ({ x: st.exposure, z: st.ticks, heading: 0 }),
});
