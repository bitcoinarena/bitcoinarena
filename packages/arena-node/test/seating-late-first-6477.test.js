// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE SEATING LEFT, COMPLETED LATE (kanban #6477, ruled 2026-12-23): the honest seats sign the seating, take the silent step past the member that signed
// nothing, and certify the second seating. That member then completes the first one with the signatures it read. The second is the later seating and stands,
// with a reserve to take in or without one, in either order of arrival, and nobody is named. Nine drawn, seven seats; seat 3 is the late one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seats, certificateOf, ROLE } from './seating-seen-fixture.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';

const X = 3, OBSERVER = 8;
// down: seats that never run (the observer is one, booted afterwards); second: the seating past X
const cases = { 'with a reserve to take in': { down: [8], second: '0124567' }, 'without a reserve': { down: [7, 8], second: '012456' } };

for (const [name, { down, second }] of Object.entries(cases)) {
  test(`#6477 ${name}: the seating left, completed late, is refused; the later one stands and nobody is named`, async () => {
    const net = seats({ dishonest: { [X]: () => ({ sig: null }) }, down });
    await net.run(90000);
    assert.equal(net.one, second, net.trail());
    const late = certificateOf(net, [0, 1, 2, 3, 4, 5, 6]);
    const later = fromHex(net.agents.get(0).certOf(net.rid, ROLE));
    const none = (i) => assert.deepEqual(net.agents.get(i).equivocationOf(net.rid), [], `seat ${i}`);
    for (const i of net.honest) {
      for (const supersede of [false, true]) {
        const r = net.agents.get(i).keepCert(net.rid, ROLE, late, { supersede });
        assert.ok(!r.kept, `seat ${i} supersede ${supersede}: ${JSON.stringify(r)}`);
      }
      assert.equal(net.certOf(i), second, `seat ${i}`);
      none(i);
    }
    // A SEAT THAT READ THE LATE ONE FIRST moves to the later one, and not back
    net.boot(OBSERVER);
    assert.equal(net.agents.get(OBSERVER).keepCert(net.rid, ROLE, late).kept, true);
    const moved = net.agents.get(OBSERVER).keepCert(net.rid, ROLE, later);
    assert.equal(moved.replaced, true, JSON.stringify(moved));
    for (const supersede of [false, true]) assert.ok(!net.agents.get(OBSERVER).keepCert(net.rid, ROLE, late, { supersede }).kept, `supersede ${supersede}`);
    assert.equal(net.certOf(OBSERVER), second);
    assert.equal(toHex(fromHex(net.agents.get(OBSERVER).certOf(net.rid, ROLE))), toHex(later));
    none(OBSERVER);
  });
}
