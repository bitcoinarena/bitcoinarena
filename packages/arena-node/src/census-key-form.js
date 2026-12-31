// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHICH FORM OF THE CENSUS KEY'S RUN AN EPOCH HAS (kanban #7945, spec 23134, 23141). ARENA_REQUIRE_CENSUS_DEAL_PROOF names an epoch, the same at every seat: below it a seat runs
// census-key-run.js, from it on census-key-run-proven.js. So all seats change between two key windows, whenever each was restarted. None, empty or 0: the old form in every epoch.
//
//   A SEAT SITS OUT ONLY ON WHAT IT KNOWS OF ITSELF. It notes its number in its database. A number that gives the epoch it is first read in another form than the noted one came too late
//   for that epoch, or was changed or taken away in it: the seat takes no part in that epoch's run and reshare, says so, and joins at the next. It still signs with the shares it has.
//   A SEAT BACK FROM OLDER CODE, whose own deal of this epoch has no proof, only says so and takes part: nobody counts that deal, but its statement can be the one the others need.
//   What other seats show moves nothing here: a dishonest one could name any number (census-key-form-watch.js only warns).
import { BOND_MATURITY_OFFSET } from '../../arena-protocol/src/bond-script.js';
import { censusKeyEpochOf } from '../../arena-protocol/src/census-key.js';
import { ProvenCensusKeyStore } from './census-key-store-proven.js';
import { censusKeyRunOf } from './census-key-run-proven.js';

/** The setting's text as { from: the first epoch of the proven form or null, unread: whether it says something that is no epoch }. */
export function proofFromOf(text) {
  const said = String(text ?? '').trim();
  if (said === '' || said === '0') return { from: null, unread: false };
  return /^[1-9][0-9]{0,8}$/.test(said) ? { from: Number(said), unread: false } : { from: null, unread: true };
}

const provenIn = (from, epoch) => from !== null && epoch >= from;
const nameOf = (from) => (from === null ? 'no number' : `number ${from}`);

/**
 * One node's run, its form chosen at every pass from the tip's epoch. `setting` is ARENA_REQUIRE_CENSUS_DEAL_PROOF as it stands; the rest is what either form takes, but `db` for its store.
 * Answers what a run answers, `form()` { from, unread, form, sitsOut } beside it, which its status carries too, and `warnings()`.
 */
export function createCensusKeyRunByEpoch({ db, setting, network, tipHeight, log = () => {}, ...options }) {
  const { from, unread } = proofFromOf(setting);
  const store = new ProvenCensusKeyStore(db);
  let heightRead = 0;
  const noted = db.prepare('SELECT from_epoch, sits_out FROM census_key_form WHERE id = 1').get() || null;
  let sitsOut = noted ? noted.sits_out : null, settled = false, running = false;
  let run = null, proven = null, epochNow = null, without = null, unprovenDeal = null;
  if (unread) log('[census-key] ARENA_REQUIRE_CENSUS_DEAL_PROOF is no epoch number: this seat runs as with none');
  else if (from !== null) log(`[census-key] every deal must be proven from epoch ${from} on, block ${from * BOND_MATURITY_OFFSET[network]}`);

  // ONE PASS READS THE TIP SEVERAL TIMES, and a block can come between: neither form is ever shown a height of the other's epochs.
  const border = from === null ? null : from * BOND_MATURITY_OFFSET[network];
  const heightFor = (on) => async () => { const tip = Number(await tipHeight()); return border === null ? tip : on ? Math.max(tip, border) : Math.min(tip, border - 1); };

  /**
   * The first height this process reads: is its number the noted one, and if not, does it change an epoch this seat may have begun? That is the tip's, or a later one it has a run of: a reorg can
   * have taken the chain back over the border while the seat restarted.
   */
  function settle(tipEpoch) {
    if (settled) return;
    const before = noted ? noted.from_epoch : null, [last] = store.runsNewestFirst(1), epoch = last ? Math.max(tipEpoch, last.epoch) : tipEpoch;
    if (before !== from) {
      if (provenIn(before, epoch) !== provenIn(from, epoch)) sitsOut = epoch;
      db.prepare('INSERT OR REPLACE INTO census_key_form (id, from_epoch, sits_out) VALUES (1, ?, ?)').run(from, sitsOut);
    }
    settled = true;
    if (sitsOut !== epoch && provenIn(from, epoch) && store.dealtUnproven(epoch, options.key)) { unprovenDeal = epoch; log(`[census-key] epoch ${epoch}: ${olderDeal}`); }
    if (sitsOut === epoch) log(`[census-key] epoch ${epoch}: THIS SEAT SITS IT OUT. It runs with ${nameOf(from)}, and that came too late for this epoch. It joins at epoch ${epoch + 1}`);
  }

  /**
   * A KEY OF THIS EPOCH STANDS AND THIS HOLDER HAS NO SHARE OF IT: its own run came to nothing and cannot tell why. Two blocks later than the anchor, so that a run that still takes its
   * shares has the time.
   */
  function shareOfKey(epoch) {
    const now = run.status().run, key = now && now.epoch === epoch ? options.standing().find((k) => k.epoch === epoch) : null;
    if (!key || store.held(key.publicKey, epoch)) { without = null; return; }
    if (without && without.epoch === epoch) {
      if (!without.said && heightRead >= without.since + 2) { without.said = true; log(`[census-key] epoch ${epoch}: ${noShare(epoch)}`); }
    } else without = { epoch, since: heightRead, said: false };
  }
  const olderDeal = 'this node\'s own deal was made by older code and has no proof, so the other holders do not count it. This node goes on without it. After a step back to older code, set a later epoch at every holder before this code runs again';
  const noShare = (epoch) => (from === null
    ? 'the key of this epoch stands and this node has no share of it. If the holders do not all have the same number, a warning of its own names them'
    : `the key of this epoch stands and this node has no share of it. The others made it without this node's deal or with another set of deals: compare ARENA_REQUIRE_CENSUS_DEAL_PROOF here (${nameOf(from)}, ${proven ? 'proofs asked for' : 'no proofs asked for'} in epoch ${epoch}) with the other holders'`);

  async function pass() {
    if (running) return { skipped: true };   // one guard for both forms: a slow pass of the old one ends before the new one starts
    running = true;
    try {
      heightRead = Number(await tipHeight());
      const epoch = censusKeyEpochOf(heightRead, network), on = provenIn(from, epoch);
      settle(epoch);
      epochNow = epoch;
      if (epoch === sitsOut) { run = null; without = null; return { idle: 'this seat sits the epoch out: its number for ARENA_REQUIRE_CENSUS_DEAL_PROOF came too late for it' }; }
      // MADE NEW AT EVERY CHANGE, so also when a reorg takes the chain back over the border: it knows what the database says, as after a restart, and nothing of the branch that went
      if (!run || on !== proven) { run = censusKeyRunOf({ ...options, db, requireProof: on, network, tipHeight: heightFor(on), log }); proven = on; }
      const done = await run.pass();
      shareOfKey(epoch);
      return done;
    } finally { running = false; }
  }

  const NOT_NOW = 'this node is in no census key run now';
  const door = (name) => (...args) => (run ? run[name](...args) : { ok: false, status: 409, why: NOT_NOW });
  const read = (name) => (...args) => (run ? run[name](...args) : null);
  const form = () => ({ from, unread, form: run === null ? null : proven ? 'proven' : 'before', sitsOut });
  return {
    pass, form, takeDeal: door('takeDeal'), takeComplaint: door('takeComplaint'), takeStatement: door('takeStatement'), takeReady: door('takeReady'), readyHeld: read('readyHeld'), dealWire: read('dealWire'),
    heldOf: (id) => { const held = run && run.heldOf(id); return held ? { ...held, proofFrom: from } : null; },
    leftOut: () => (run && run.leftOut ? run.leftOut() : []),
    status: () => ({ ...(run ? run.status() : { run: null, reshare: null, recent: [] }), dealProof: form() }),
    warnings: () => [
      ...(unread ? [{ kind: 'census key setting', urgent: true, says: 'ARENA_REQUIRE_CENSUS_DEAL_PROOF on this node is no epoch number, so it counts as none. Set the number the other nodes have.' }] : []),
      ...(sitsOut !== null && sitsOut === epochNow ? [{ kind: 'census key setting', urgent: true,
        says: `This node takes no part in the census key of epoch ${sitsOut}: ARENA_REQUIRE_CENSUS_DEAL_PROOF (${nameOf(from)}) came or changed too late for it. It joins again at epoch ${sitsOut + 1}.` }] : []),
      ...(unprovenDeal !== null && unprovenDeal === epochNow ? [{ kind: 'census key setting', urgent: true, says: `Census key, epoch ${unprovenDeal}: ${olderDeal}.` }] : []),
      ...(without && without.said ? [{ kind: 'census key without this node', urgent: true, says: `Census key, epoch ${without.epoch}: ${noShare(without.epoch)}.` }] : []),
    ],
  };
}
