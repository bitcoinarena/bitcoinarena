// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT A NODE KEEPS OF THE CENSUS KEY WITH ARENA_REQUIRE_CENSUS_DEAL_PROOF ON (kanban #6287, #6273): the same tables as census-key-store.js, a deal with its dealer's proof and the height it came at,
// and the records of a holder that this node can account for.
import { toHex } from '../../arena-protocol/src/hash.js';
import { durably, transact } from './store.js';
import { CensusKeyStore } from './census-key-store.js';

const buf = (b) => Buffer.from(b);
const u8 = (b) => new Uint8Array(b);

export class ProvenCensusKeyStore extends CensusKeyStore {
  /** This node's signature on a record and the state that says it signed, in one commit: never the one without the other (kanban #6287). */
  /** `unless` is asked inside the same commit; where it answers, nothing is written (kanban #7963). */
  keepSigned(runId, epoch, state, statement, { unless = null } = {}) {
    transact(this.db, () => {
      if (unless && unless()) return;
      this.putRunState(runId, epoch, state); this.keepStatement(runId, statement, { most: () => Infinity });
    }, { durable: true });
  }

  /** The first signed deal per dealer stands: a second deal by one dealer writes nothing. `proof` its dealer's proof (#6273), `height` the block it came at (kanban #6287). */
  keepDeal(runId, dealer, wire, { durable = false, proof = null, height = null } = {}) {
    const write = () => this.db.prepare('INSERT OR IGNORE INTO census_key_deals (run_id, dealer, wire, accepted_ms, proof, height) VALUES (?, ?, ?, ?, ?, ?)')
      .run(buf(runId), buf(dealer), buf(wire), this.now(), proof ? buf(proof) : null, height).changes > 0;
    // THIS NODE'S OWN DEAL IS ON THE DISK BEFORE IT LEAVES (kanban #1243): a lost one made the node deal a second, different deal after a power loss
    return durable ? durably(this.db, write) : write();
  }

  /** `wire` in place of the malformed deal `old` that an older version kept (kanban #6274). */
  replaceDeal(runId, dealer, old, wire, { proof = null, height = null } = {}) {
    return this.db.prepare('UPDATE census_key_deals SET wire = ?, accepted_ms = ?, proof = ?, height = ? WHERE run_id = ? AND dealer = ? AND wire = ?')
      .run(buf(wire), this.now(), proof ? buf(proof) : null, height, buf(runId), buf(dealer), buf(old)).changes > 0;
  }

  /** The proof of a deal held without one. `height`: where the deal counts only from now on. */
  keepProof(runId, dealer, wire, proof, height = null) {
    return this.db.prepare('UPDATE census_key_deals SET proof = ?, height = COALESCE(?, height) WHERE run_id = ? AND dealer = ? AND wire = ? AND proof IS NULL')
      .run(buf(proof), height, buf(runId), buf(dealer), buf(wire)).changes > 0;
  }

  proofOf(runId, dealer) {
    const row = this.db.prepare('SELECT proof FROM census_key_deals WHERE run_id = ? AND dealer = ?').get(buf(runId), buf(dealer));
    return row && row.proof ? u8(row.proof) : null;
  }

  /** Whether this node's own deal in a run of this epoch has no proof: code that makes none dealt it (kanban #7945). */
  dealtUnproven(epoch, key) {
    return !!this.db.prepare('SELECT 1 FROM census_key_deals JOIN census_key_runs USING (run_id) WHERE epoch = ? AND dealer = ? AND proof IS NULL LIMIT 1').get(epoch, buf(key));
  }

  /** Every deal without its bytes: { dealer, tag, proof (hex or null), height (null in a row from before) }, by dealer. `tag` as in dealTags. */
  dealMarks(runId) {
    return this.db.prepare('SELECT dealer, substr(wire, -64) AS tag, proof, height FROM census_key_deals WHERE run_id = ? ORDER BY dealer').all(buf(runId))
      .map((r) => ({ dealer: toHex(u8(r.dealer)), tag: toHex(u8(r.tag)), proof: r.proof ? toHex(u8(r.proof)) : null, height: r.height }));
  }

  /** The dealers a proven complaint names in this run, hex. */
  complainedOf(runId) {
    return this.db.prepare('SELECT DISTINCT dealer FROM census_key_complaints WHERE run_id = ? ORDER BY dealer').all(buf(runId)).map((r) => toHex(u8(r.dealer)));
  }

  /**
   * Every signed statement is kept, a second record by one node too: that is what names an equivocator.
   * NO MORE THAN `most()` RECORDS BROUGHT BY ONE NODE (kanban #4728). A node brings a record when it is the first here to sign it. One that is signed here already is never refused
   * (kanban #6287). Two are free; for more the caller names how many it can account for.
   * Answers whether the statement is kept here, now or before.
   */
  keepStatement(runId, { node, recordId, signature }, { most = () => 2 } = {}) {
    if (!this.recordSigned(runId, recordId)) {
      const brought = this.db.prepare(`SELECT COUNT(*) AS n FROM census_key_statements s WHERE run_id = ? AND node = ?
        AND NOT EXISTS (SELECT 1 FROM census_key_statements e WHERE e.run_id = s.run_id AND e.record_id = s.record_id AND e.rowid < s.rowid)`).get(buf(runId), buf(node)).n;
      if (brought >= 2 && brought >= most()) return false;
    }
    this.db.prepare('INSERT OR IGNORE INTO census_key_statements (run_id, node, record_id, signature) VALUES (?, ?, ?, ?)').run(buf(runId), buf(node), buf(recordId), buf(signature));
    return true;
  }
  /** Whether any holder's statement of this record is here. */
  recordSigned(runId, recordId) {
    return !!this.db.prepare('SELECT 1 FROM census_key_statements WHERE run_id = ? AND record_id = ? LIMIT 1').get(buf(runId), buf(recordId));
  }
}
