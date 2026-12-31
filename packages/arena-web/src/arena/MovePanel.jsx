// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE MOVE WINDOW (kanban #598, the owner 2026-10-23: "da soll ein Fenster aufgehen: Move from Federation X to Federation Y mit einem amount,
// standardmässig alles von der Federation"): From - the federations that hold this wallet's funds, the fullest first -, To - every other
// federation that takes deposits -, and the amount, filled with all that From can send after the fees as soon as it is read. The page keeps
// its rules and hands them over: `feds` ([{ id, label, sats, from, to }]), `canOf(id)` (the exact msat From can send), `move({ from, to,
// amountMsat (null: all), onStep })` (ARENACLIENT.movePlayerWallet), `onMoved` (history and balance read again; it may answer the federations as
// the balance reads them after the move, and the window shows those - kanban #3786).
import React from 'react';

const satOf = (msat) => `${(BigInt(msat) / 1000n).toLocaleString('en-US')} sat`;
const short = (id) => String(id || '').slice(0, 8);

// THE AMOUNT AS TYPED, CHECKED BEFORE MOVE (kanban #2959, feedback #300): every non-digit was dropped, so "-1" became a 1 sat move, letters left
// the button on, and 999,999 was offered while the line above said at most 3,000. A whole number (thousands separators , space ' _ allowed) from 1
// to what the federation can send after the fees; otherwise the button is off and one line says why.
export function moveAmountCheck(text, can) {
  const raw = String(text ?? '').trim();
  if (!raw) return { ok: false, words: '' };
  if (!/^[0-9][0-9,' _]*$/.test(raw)) return { ok: false, words: 'Enter a whole number of sat (digits only).' };
  const sat = Number(raw.replace(/[^0-9]/g, ''));
  if (!(sat > 0)) return { ok: false, words: 'A move is more than 0 sat.' };
  if (can !== null && can !== undefined && BigInt(sat) * 1000n > BigInt(can)) return { ok: false, words: `At most ${(Number(BigInt(can) / 1000n)).toLocaleString('en-US')} sat can be sent after the fees.` };
  return { ok: true, sat, words: '' };
}

export class MovePanel extends React.Component {
  constructor(props) {
    super(props);
    // the federation the window was opened for when it can be moved out of (kanban #8045), else the fullest
    const froms = (props.feds || []).filter((f) => f.from).sort((a, b) => b.sats - a.sats);
    const from = froms.find((f) => f.id === props.from) || froms[0];
    this.gone = false;
    this.state = { feds: null, from: from ? from.id : '', to: '', can: null, amount: '', edited: false, status: null, busy: false };
    this.state.to = this.filledTo(this.targets(this.state.from));
  }
  set(u) { if (!this.gone) this.setState(u); }
  componentDidMount() { if (this.state.from) this.read(this.state.from); }
  componentWillUnmount() { this.gone = true; }
  feds() { return this.state.feds || this.props.feds || []; }
  targets(from) { return this.feds().filter((f) => f.to && f.id !== from); }
  // ONLY A LISTED FEDERATION IS FILLED IN (kanban #8045): one this browser only confirmed waits for the player's own choice
  filledTo(tos) { const f = tos.find((t) => t.listed !== false); return f ? f.id : ''; }
  async read(from) {
    this.set({ can: null, amount: '', edited: false });
    try {
      const can = await this.props.canOf(from);
      if (this.state.from !== from) return;
      this.set({ can, amount: can > 0n ? String(can / 1000n) : '' });
    } catch (e) { this.set({ can: 0n, status: { words: `What federation ${short(from)} can send could not be read: ${e && e.message ? e.message : e}`, kind: 'bad' } }); }
  }
  pickFrom(id) {
    const to = this.state.to && this.state.to !== id ? this.state.to : this.filledTo(this.targets(id));
    this.set({ from: id, to, status: null });
    this.read(id);
  }
  async go() {
    const { from, to, can, amount, edited } = this.state;
    if (!from || !to) { this.set({ status: { words: 'Choose a federation to move from and one to move to.', kind: 'bad' } }); return; }
    const sat = Number(String(amount).replace(/[^0-9]/g, ''));
    if (!(sat > 0)) { this.set({ status: { words: 'A move is more than 0 sat.', kind: 'bad' } }); return; }
    // ALL OF IT, EXACTLY (not rounded down to whole sat) while the amount is the one filled in
    const all = can !== null && !edited && BigInt(sat) === can / 1000n;
    const amountMsat = all ? null : BigInt(sat) * 1000n;
    if (can !== null && amountMsat !== null && amountMsat > can) { this.set({ status: { words: `Federation ${short(from)} can send ${satOf(can)} after the fees. Choose a smaller amount.`, kind: 'bad' } }); return; }
    this.set({ busy: true, status: { words: 'Opening both wallets …', kind: 'busy' } });
    let r;
    try {
      r = await this.props.move({ from, to, amountMsat, onStep: (m) => this.set({ status: { words: m.state === 'swapping' ? `Moving ${satOf(m.amountMsat)} over Lightning …` : String(m.state), kind: 'busy' } }) });
    } catch (e) { r = { ok: false, why: e && e.message ? e.message : String(e) }; }
    if (r && r.ok) {
      this.set({ busy: false, status: { words: `Moved ${satOf(r.movedMsat)} from federation ${short(from)} to federation ${short(to)}${r.feeMsat ? ` (fee ${satOf(r.feeMsat)})` : ''}.`, kind: 'ok' } });
      // THE SAME BALANCE AS THE FEDERATIONS TAB (kanban #3786, feedback #521: From still said '3,000 sats' after the move beside the fee line's 2,900):
      // the federations the page reads after the move replace the ones it opened with; a From that holds nothing now gives way to the fullest
      let fresh = null;
      if (this.props.onMoved) { try { fresh = await this.props.onMoved(r); } catch { fresh = null; } }
      let next = from;
      if (Array.isArray(fresh)) {
        const froms = fresh.filter((f) => f.from).sort((a, b) => b.sats - a.sats);
        if (!froms.some((f) => f.id === from) && froms[0]) next = froms[0].id;
        const to2 = this.state.to && this.state.to !== next && fresh.some((f) => f.to && f.id === this.state.to) ? this.state.to
          : this.filledTo(fresh.filter((f) => f.to && f.id !== next));
        this.set({ feds: fresh, from: next, to: to2 });
      }
      this.read(next);
    // kanban #3777: a failed payment still holding sats is not "nothing moved" - the why names them; the balance is read again
    } else { this.set({ busy: false, status: { words: `${r && r.heldMsat > 0n ? 'The move failed' : 'Nothing was moved'}: ${(r && r.why) || 'the move stopped'}`, kind: 'bad' } }); if (r && r.heldMsat > 0n) this.read(from); }
  }
  render() {
    const feds = this.feds();
    const { from, to, can, amount, status, busy } = this.state;
    const froms = (feds || []).filter((f) => f.from).sort((a, b) => b.sats - a.sats), tos = this.targets(from);
    const check = moveAmountCheck(amount, can);
    // HOLDS SATS AND CANNOT SEND (kanban #8045): named with why, never "no funds"
    // The one the window was opened for is said first, before the choice of another
    const held = (feds || []).filter((f) => f.sats > 0 && !f.from && f.why);
    const line = (f) => <div key={f.id} className="mv-status bad mv-stuck">Federation {short(f.id)} {f.why}.</div>;
    const asked = held.filter((f) => f.id === this.props.from).map(line), stuck = held.filter((f) => f.id !== this.props.from).map(line);
    if (!froms.length) return <div className="mv-panel">{held.length ? [...asked, ...stuck] : <div className="muted">No federation holds funds of this wallet yet, so there is nothing to move.</div>}</div>;
    return (
      <div className="mv-panel">
        {asked}
        <label className="mv-row">From
          <select id="arena-mv-from" value={from} disabled={busy} onChange={(e) => this.pickFrom(e.target.value)}>
            {froms.map((f) => <option key={f.id} value={f.id}>{f.label} · {f.sats.toLocaleString('en-US')} sat</option>)}</select></label>
        <label className="mv-row">To
          <select id="arena-mv-to" value={to} disabled={busy || !tos.length} onChange={(e) => this.set({ to: e.target.value, status: null })}>
            {tos.length && !to ? <option value="">Choose a federation</option> : null}
            {tos.length ? tos.map((f) => <option key={f.id} value={f.id}>{f.label}</option>) : <option value="">none</option>}</select></label>
        {!tos.length ? <div className="mv-status bad" id="arena-mv-none">No other federation takes money now. You can withdraw it instead.</div> : null}
        {stuck}
        <label className="mv-row">Amount (sat)
          <span className="mv-amt"><input id="arena-mv-amount" inputMode="numeric" value={amount} disabled={busy} placeholder={can === null ? 'reading …' : '0'}
            onChange={(e) => this.set({ amount: e.target.value, edited: true, status: null })} />
            <button type="button" className="mv-all" disabled={busy || !can} onClick={() => this.set({ amount: String(can / 1000n), edited: false })}>All</button></span></label>
        <div className="muted" id="arena-mv-can">{can === null ? 'Reading what it can send …' : can > 0n ? `All it can send after the fees: ${satOf(can)}.` : 'Nothing to send from this federation after the fees.'}</div>
        {check.words ? <div className="mv-status bad" id="arena-mv-check">{check.words}</div> : null}
        <button type="button" id="arena-mv-go" disabled={busy || !to || !can || !check.ok} onClick={() => this.go()}>{busy ? 'Moving …' : check.ok ? `Move ${check.sat.toLocaleString('en-US')} sat` : 'Move'}</button>
        {status ? <div className={`mv-status ${status.kind}`} id="arena-mv-status">{status.words}</div> : null}
      </div>);
  }
}
