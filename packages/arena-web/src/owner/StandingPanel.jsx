// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE OWNER DASHBOARD'S STANDING, IN REACT (kanban #564): how this node is drawn - draws missed in a row, its bond, its share of all bonds,
// the rounds it qualified for, its bond against the minimum most rounds ask and the network's minimum (a rise with its notice) - and every
// warning in plain words (kanban #553), from GET /owner/seatings and GET /owner/standing. The page's badge is told of missed draws. Below
// them the node's round posting (kanban #702, RoundPosting.jsx).
import React from 'react';
import { RoundPosting } from './RoundPosting.jsx';

/** Each warning kind in the owner's words. */
export const KIND = Object.freeze({ 'missed seatings': 'Missed draws', 'losing brackets': 'Bond below the minimum', 'near the floor': 'Bond at the minimum',
  'falling share': 'Your share is shrinking', 'address changed': 'Address changed', 'census key': 'Census key failing', 'census key dead': 'Census key out of reach', 'slash started': 'A slash was started', unreachable: 'Not reachable from outside', 'advertisement update unpaid': 'Node wallet empty: advertisement update not sent' });
const n = (x) => Number(x).toLocaleString('en-US');
const pct = (x) => (typeof x === 'number' ? `${(x * 100).toFixed(1)} %` : '-');
/** The seat's missed-draw warning first, then the standing's. */
export const warningsOf = (seat, st) => [...(seat && seat.warning ? [{ urgent: true, kind: 'missed seatings', says: seat.warning.says, update: seat.warning.update }] : []), ...((st && st.warnings) || [])];

export class StandingPanel extends React.Component {
  constructor(props) { super(props); this.state = { loaded: false, seat: null, standing: null, error: null, ...(props.initial || {}) }; }
  async componentDidMount() {
    if (this.state.loaded || !this.props.api) return;
    try {
      const [seat, standing] = await Promise.all([this.props.api.get('/owner/seatings'), this.props.api.get('/owner/standing')]);
      this.setState({ loaded: true, seat, standing });
      if (seat && seat.warning && this.props.onMissed) this.props.onMissed(seat.missedInARow);
    } catch (e) { this.setState({ loaded: true, error: e.message }); }
  }
  render() {
    const { loaded, seat, standing: st, error } = this.state;
    if (!loaded) return <p className="sub">reading…</p>;
    if (error || !seat || !st) return <p className="err">{error || 'not readable'}</p>;
    const warns = warningsOf(seat, st);
    const min = st.bondMin;
    return (
      <div>
        <div className="row"><span>Draws missed in a row</span><b>{seat.missedInARow}</b></div>
        <div className="row"><span>Bond</span><b>{st.ownBondSats === null ? 'not in the census yet' : `${n(st.ownBondSats)} sat`}</b></div>
        <div className="row"><span>Your share of all bonds</span><b>{pct(st.ownWeight)}</b></div>
        <div className="row"><span>Recent rounds your bond qualified for</span><b>{st.bracketsServed.eligible} of {st.bracketsServed.of}</b></div>
        {st.draws && st.draws.of ? <div className="row"><span>Of those, rounds the draw picked your node for</span><b>{st.draws.drawn} of {st.draws.of}</b></div> : null}
        {/* kanban #3932: both counts in plain words */}
        {st.explained ? <><p className="sub">{st.explained.brackets}</p><p className="sub">{st.explained.draws}</p></> : null}
        <div className="row"><span>Bond compared with the minimum most rounds ask</span><b>{typeof st.headroom === 'number' ? `${st.headroom.toFixed(2)}× of ${n(st.commonBondMinSats)} sat` : '-'}</b></div>
        {min && min.inForce !== null ? <div className="row"><span>Network minimum bond now</span><b>{n(min.inForce)} sat{min.pending
          ? ` · rising to ${n(min.pending.value)} sat at block ${min.pending.effectiveAt} if it holds (notice ${min.noticeBlocks} blocks)` : ''}</b></div> : null}
        {/* kanban #3935: per game, whether this node can be drawn for it and why not */}
        {(st.games || []).map((g) => <div className="row" key={g.name}><span>Drawn for {g.title}{typeof g.share === 'number' ? ` (${Math.round(g.share * 100)} % of rounds)` : ''}</span>
          <b title={g.why}>{g.eligible === true ? 'yes' : g.eligible === null ? `maybe: ${g.why}` : `no: ${g.why}`}</b></div>)}
        {warns.length ? warns.map((w, i) => (
          <React.Fragment key={i}>
            <p className={w.urgent ? 'err' : 'sub'}><b>{KIND[w.kind] || w.kind}</b>: {w.fix ? w.says.replace(/ Fix \(.*$/, '') : w.says}</p>
            {w.fix ? <ol className="sub">{w.fix.steps.map((x, j) => <li key={j}>{x}</li>)}</ol> : null}
            {w.update ? <p className="sub">Step out until it is fixed: <code>{w.update}</code></p> : null}
          </React.Fragment>))
          : <p className="sub ok">No warning: this node shows up when drawn, and its bond is above the safety margin.</p>}
        {/* kanban #3934: peers this node cannot dial directly, reached through a fallback egress (WARP / Tor) */}
        {st.egress && st.egress.viaFallback && st.egress.viaFallback.length ? <>
          <p className="sub"><b>Reached only through a fallback</b>: this node could not connect to these peers directly and reaches them through {[...new Set(st.egress.viaFallback.map((x) => x.kind === 'warp' ? 'Cloudflare WARP' : x.kind === 'tor' ? 'Tor' : 'a SOCKS proxy'))].join(' and ')}. Direct is tried again every few minutes.</p>
          <ul className="sub">{st.egress.viaFallback.map((x, i) => <li key={i}><code>{x.peer}</code> via {x.via}{x.directError ? ` (direct: ${x.directError})` : ''}</li>)}</ul>
        </> : null}
        {st.egress && st.egress.enabled === false ? <p className="sub">Fallback egress is off (arena.conf fallback_proxies=off): a peer not reached directly is not reached.</p> : null}
        {/* WHO POSTS THE DAY'S ROUNDS (kanban #702): this node when it is on duty, if its wallet can pay */}
        <RoundPosting api={this.props.api} initial={this.props.initialDuty} />
      </div>
    );
  }
}

/**
 * NOT REACHABLE FROM OUTSIDE (kanban #3932, spec ruling 2026-11-28 point 3): the node's own check (GET /owner/standing reach) said the network
 * cannot reach it - red, the fix steps for its kind of address, and one button: step out until fixed (the serving = false update, one
 * transaction, its fee read first from POST /owner/serving without post). Stepped out: the button back. Nothing while it is reached.
 */
export class OutsideReach extends React.Component {
  constructor(props) { super(props); this.state = { standing: null, plan: null, busy: false, said: null, error: null, ...(props.initial || {}) }; }
  async componentDidMount() {
    if (this.state.standing || !this.props.api) return;
    try {
      const standing = await this.props.api.get('/owner/standing');
      this.setState({ standing });
      const w = standing && standing.reach && standing.reach.warning;
      if (this.props.onUnreachable) this.props.onUnreachable(!!w, standing);
      if ((w && !standing.steppedOut) || standing.steppedOut) await this.plan(!standing.steppedOut ? false : true);
    } catch (e) { this.setState({ error: e.message }); }
  }
  async plan(serving) {
    if (!this.props.api.post || !this.props.api.signed) return;
    let r; try { r = await this.props.api.post('/owner/serving', await this.props.api.signed('serving', { serving })); } catch (e) { r = { ok: false, why: e.message }; }
    this.setState({ plan: r && r.ok ? r.plan : null, said: r && r.ok ? null : (r && r.why) || null });
  }
  async go(serving) {
    this.setState({ busy: true });
    let r; try { r = await this.props.api.post('/owner/serving', await this.props.api.signed('serving', { serving, post: true })); } catch (e) { r = { ok: false, why: e.message }; }
    this.setState({ busy: false, said: r && r.ok ? (r.update ? `Sent: ${r.update.txid}. The census takes it in about 6 blocks.` : 'Nothing to change.') : (r && r.why) || 'not sent' });
  }
  render() {
    const { standing: st, plan, busy, said } = this.state;
    if (!st) return null;
    const w = st.reach && st.reach.warning;
    const fee = plan && plan.feeSats ? ` (one transaction, fee about ${Number(plan.feeSats).toLocaleString('en-US')} sat)` : ' (one transaction)';
    if (st.steppedOut) return (
      <div className="card"><p className="sub"><b>Stepped out</b>{st.steppedOutBy === 'auto' ? ' by the node (auto_step_out)' : ''}: not in the census, not drawn, not counted absent; the bond is untouched.</p>
        <button disabled={busy} onClick={() => this.go(true)}>Serve again{fee}</button>{said ? <p className="sub">{said}</p> : null}</div>);
    if (!w) return null;
    return (
      <div className="card bad">
        <p className="err"><b>Your node cannot be reached from outside.</b> {w.says.replace(/ Fix \(.*$/, '')}</p>
        <p className="sub">Fix ({w.fix.title}):</p>
        <ol className="sub">{w.fix.steps.map((x, j) => <li key={j}>{x}</li>)}</ol>
        <button disabled={busy} onClick={() => this.go(false)}>Step out until fixed{fee}</button>
        {st.autoStepOut ? <p className="sub">auto_step_out is on: the node steps out by itself after 6 hours of failures from 3 peers.</p> : null}
        {said ? <p className="sub">{said}</p> : null}
      </div>);
  }
}
