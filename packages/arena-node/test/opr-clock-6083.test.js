// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6083, #6084: an Orange Pill Run with a device clock that is wrong. The run was started, marked and ended by that clock: 40 s behind, no mark was receipted;
// 40 s ahead, the attempt was refused as over; ten minutes either way, lost. The package's script over seven stand-in seats on the true time; only the page's Date is off.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { world, until } from './opr-seats-fixture.js';

for (const [name, skew] of [['right', 0], ['40 s behind', -40_000], ['ten minutes behind', -600_000], ['40 s ahead', 40_000], ['ten minutes ahead', 600_000]]) {
  test(`#6083 device clock ${name}: the run starts on the seats' time and is held and receipted`, { timeout: 90_000 }, async () => {
    const w = world(), p = w.load({ skew });
    try {
      await until(p.done, 30_000, 'the run');
      const o = p.O();
      assert.equal(o.stopped, undefined, `stopped: ${o.stopped}`);
      assert.ok(o.result.receipts >= 5, `${o.result.receipts} receipts`);
      assert.ok([1, 2, 3, 4, 5, 6, 7].filter((n) => w.held(n) === o.local.steps).length >= 5, 'held by five seats');
    } finally { w.end(); }
  });
}

// the first ask for the seats' time gets no answer, the second does: with the device a little ahead the page has begun its countdown by its own clock by then
for (const [name, skew] of [['20 s ahead', 20_000], ['20 s behind', -20_000]]) {
  test(`#6901 device clock ${name} and the first ask for the seats' time fails: the second one corrects it`, { timeout: 90_000 }, async () => {
    const w = world(), p = w.load({ skew, timeFails: 1 });
    try {
      await until(p.done, 30_000, 'the run');
      const o = p.O();
      assert.equal(o.stopped, undefined, `stopped: ${o.stopped}`);
      assert.ok(o.result.receipts >= 5, `${o.result.receipts} receipts`);
    } finally { w.end(); }
  });
}

// "came up too late" needs the seats' time or a proven failure to get it (ruled on kanban #6901): ten minutes ahead, the first ask fails - or every one
test('#6901 device clock ten minutes ahead and the first ask for the seats\' time fails: "too late" waits for the next one, and the run is held', { timeout: 90_000 }, async () => {
  const w = world(), p = w.load({ skew: 600_000, timeFails: 1 });
  try {
    await until(p.done, 30_000, 'the run');
    const o = p.O();
    assert.equal(o.stopped, undefined, `stopped: ${o.stopped}`);
    assert.ok(o.result.receipts >= 5, `${o.result.receipts} receipts`);
  } finally { w.end(); }
});

test('#6901 device clock ten minutes ahead and no seat ever says its time: "too late" after 10 s of asking, not before', { timeout: 90_000 }, async () => {
  const w = world(), t0 = w.now(), p = w.load({ skew: 600_000, timeFails: 99 });
  try {
    await until(p.done, 30_000, 'the refusal');
    assert.match(p.O().stopped || '', /came up too late/);
    assert.ok(w.now() - t0 >= 9_500 && w.now() - t0 < 25_000, `said after ${w.now() - t0} ms of the seats' time`);
  } finally { w.end(); }
});

test('#6901 device clock right and no seat says its time: nothing is waited for, the run is held', { timeout: 90_000 }, async () => {
  const w = world(), p = w.load({ timeFails: 99 });
  try {
    await until(p.done, 30_000, 'the run');
    const o = p.O();
    assert.equal(o.stopped, undefined, `stopped: ${o.stopped}`);
    assert.ok(o.result.receipts >= 5, `${o.result.receipts} receipts`);
  } finally { w.end(); }
});
