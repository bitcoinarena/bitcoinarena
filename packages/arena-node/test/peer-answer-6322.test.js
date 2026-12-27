// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// a22 n10-seat-served 1: ONE panel member's GET /slash-release answer that is valid JSON but no such object (`null`, or `pegins` a number) makes release()
// (slash-release-run.js step 1: `s.release` of null, `...s.pegins` of a number, outside any catch) throw at every other panel member, every pass: the slash's
// release is never built, signed or sent although 7 of 8 members are honest and 3 of each panel are enough.
// SAFE: a member whose answer does not read counts as saying nothing; the honest members' release goes out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { B, START_HEIGHT, panelWho, world } from './slash-world-6322.js';

const BAD = B[3];
const honest = panelWho.filter(({ p }) => p !== BAD);
async function run(says) {
  const w = world({ who: panelWho, tip: START_HEIGHT + 1, serve: (k, path, body) => (says && k === BAD.hex ? says(body) : body) });
  const why = [];
  for (let i = 0; i < 4; i++) why.push(...(await w.passAll(honest)).filter((r) => r.ok === false).map((r) => r.why));
  return { sent: w.c.mempool.length, kept: honest.filter(({ p }) => w.run(p).served(w.start.hex).release).length, why: [...new Set(why)].slice(-2) };
}

test('a22-n10-1 control: with that member merely silent the other seven release the slash', async () => {
  const r = await run(() => ({}));
  assert.equal(r.sent, 1, JSON.stringify(r));
});
for (const [name, says] of [['null', () => null], ['pegins a number', () => ({ pegins: 1 })]]) {
  test(`a22-n10-1: one panel member answering ${name} does not stop the release of the other seven`, async () => {
    const r = await run(says);
    console.log('  MEASURED:', JSON.stringify(r));
    assert.equal(r.sent, 1, `one member's answer stopped the slash's release at all seven honest members: ${JSON.stringify(r)}`);
  });
}
