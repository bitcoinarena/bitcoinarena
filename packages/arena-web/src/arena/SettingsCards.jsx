// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// SETTINGS' OWN CARDS IN REACT (kanban #564, the Arena page): the name others see (update only), Graphics' FPS switch, the client logs
// to copy, the seed phrase (its backup line, Show, restore by the 24 words or the seed) and deleting this account from this browser
// (what it holds said first, "I have my 24 words or my Nostr key" before the button). The page keeps every rule - the lobby's name, the
// stored switch, the log copy, the seed restore, the account's deletion - and hands them over; each card is drawn into its own section.
import React from 'react';

// kanban #3698 (report #462): the lobby's own rule, arena-protocol lobby-name.js LOBBY_NAME_MAX (the field took 32); held equal by test/settings.test.mjs
export const NAME_MAX = 24;

export class NameCard extends React.Component {
  constructor(props) { super(props); this.state = { typed: null, why: '', bad: false }; }
  update() {
    const t = (this.state.typed ?? this.props.current).trim();
    if (!t) { this.setState({ why: 'A name is needed.', bad: true }); return; }
    // kanban #3698: a refusal keeps what was typed in the field (it used to snap back to the old name) and says why as an error
    const refused = this.props.onUpdate(t);
    this.setState(refused ? { why: refused, bad: true } : { why: 'Updated.', bad: false, typed: null });
  }
  render() {
    const value = this.state.typed ?? this.props.current;
    const t = value.trim();
    return (<>
      <h3>Name</h3>
      <div className="muted">Current name</div>
      <div className="name-row">
        <input id="arena-name-field" type="text" autoComplete="off" spellCheck={false} maxLength={NAME_MAX} value={value} onChange={(e) => this.setState({ typed: e.target.value })} />
        <button id="arena-name-update" type="button" className="primary" disabled={!t || t === this.props.current} onClick={() => this.update()}>Update</button>
      </div>
      {this.state.bad ? <div className="muted bad" role="alert" style={{ color: '#f85149' }}>{this.state.why}</div> : <div className="muted">{this.state.why}</div>}
      {/* kanban #3803: each tab of a browser is a separate player - said where the name is, with the other open tabs' players */}
      {this.props.note ? <div className="muted" id="arena-name-tabs">{this.props.note}</div> : null}
    </>);
  }
}

// SHOW FPS (2026-10-17: "show fps is default off everywhere, there is a toggle in settings"): the switch alone, in its host inside the page's
// Graphics card (Tick Tock's quality select stands before it)
export class GraphicsCard extends React.Component {
  constructor(props) { super(props); this.state = { on: !!props.on }; }
  render() {
    return (<>
      <label className="fps-toggle"><input type="checkbox" id="arena-fps-toggle" checked={this.state.on} onChange={(e) => { this.setState({ on: e.target.checked }); this.props.onToggle(e.target.checked); }} /> Show FPS</label>
    </>);
  }
}

export class LogsCard extends React.Component {
  constructor(props) { super(props); this.state = { said: '' }; }
  async copy() { this.setState({ said: await this.props.onCopy() }); }
  render() {
    return (<>
      <h3>Client logs</h3>
      <div className="muted">What this page did - its log lines, sockets and run state, no seed or keys - to paste to Claude.</div>
      <button id="arena-logs-copy" type="button" onClick={() => this.copy()}>Copy client logs</button>
      <div className="muted">{this.state.said}</div>
    </>);
  }
}

// RESTORE, OVERWRITING THIS TAB'S SEED: the 24 words or the 64 hex
export class SeedCard extends React.Component {
  constructor(props) { super(props); this.state = { text: '', why: '' }; }
  restore() { const got = this.props.onRestore(this.state.text); this.setState({ why: got.ok ? 'restored - reloading' : got.why }); }
  render() {
    return (<>
      <h3>Seed phrase</h3>
      <div className="muted" id="arena-settings-backup">{this.props.backup || 'This wallet is backed up.'}</div>
      <button id="arena-phrase-show" type="button" className="primary" onClick={() => this.props.onShow()}>Show seed phrase</button>
      <div className="muted">Restore: your 12 or 24 words (or your seed, 64 hex) replace this tab's seed, and the page reloads.</div>
      <div className="name-row">
        <input type="password" autoComplete="off" placeholder="your 12 or 24 words, or your seed (64 hex)" value={this.state.text} onChange={(e) => this.setState({ text: e.target.value })} />
        <button type="button" onClick={() => this.restore()}>use my seed</button>
      </div>
      <div className="muted">{this.state.why}</div>
    </>);
  }
}

// DELETE THIS ACCOUNT FROM THIS BROWSER (2026-10-11: "Im settings screen gibt es die Möglichkeit seinen Account wieder zu löschen um sich
// mit Nostr oder ähnlich einzuloggen"): this tab's phrase, its wallets' data and the Nostr login forgotten here, the start screen back.
// Nothing is sent or spent: the same 24 words or Nostr key bring the wallet back in any browser.
export class AccountCard extends React.Component {
  constructor(props) { super(props); this.state = { asking: false, holds: '', saved: false, why: '' }; }
  ask() { this.setState({ asking: true, holds: this.props.holds(), saved: false, why: '' }); }
  remove() {
    // kanban #7958: what the wallet holds or a payment on its way may have changed since the question: it is said first, and asked again. After the
    // delete the page is left at once - the wallets still open here must not write into stores that are gone
    const holds = this.props.holds();
    if (holds !== this.state.holds) { this.setState({ holds, saved: false, why: 'This has changed since you were asked. Read it and confirm again.' }); return; }
    const r = this.props.onDelete();
    if (!r.ok) { this.setState({ why: r.why }); return; }
    this.setState({ why: 'Deleted from this browser - opening the start screen' });
    if (this.props.onDeleted) this.props.onDeleted();
  }
  render() {
    const { asking, holds, saved, why } = this.state;
    return (<>
      <h3>Account</h3>
      <div className="muted" id="arena-acct-who">{this.props.who}</div>
      {asking ? null : <button id="arena-acct-delete" type="button" className="danger" onClick={() => this.ask()}>Delete this account from this browser</button>}
      <div className="risk" id="arena-acct-risk">Deleting removes this wallet from this browser. Without your words or your Nostr key, the money in it is lost for good.</div>
      {asking ? (
        <div id="arena-acct-confirm">
          {holds ? <div className="risk">{holds}</div> : null}
          <label className="muted" style={{ display: 'flex', gap: 8, alignItems: 'flex-start', margin: '8px 0' }}>
            <input type="checkbox" style={{ width: 'auto', margin: '2px 0 0' }} checked={saved} onChange={(e) => this.setState({ saved: e.target.checked })} />
            <span>I have my words or my Nostr key. Without them the money in this wallet cannot be opened again.</span></label>
          <div className="name-row">
            <button id="arena-acct-go" type="button" className="primary danger" disabled={!saved} onClick={() => this.remove()}>Delete and log in again</button>
            <button type="button" onClick={() => this.setState({ asking: false })}>Cancel</button>
          </div>
        </div>) : null}
      <div className="muted" id="arena-acct-why">{why}</div>
    </>);
  }
}

// FEDERATIONS YOU CONFIRMED (§23.6): not on the page's known-good list, trusted by the player; Forget and the page asks again
export class ConfirmedFederationsCard extends React.Component {
  render() {
    const { list = [], onForget } = this.props;
    return (<>
      <h3>Federations you confirmed</h3>
      <div className="muted">Federations not on this page's known-good list that you chose to trust. Forget one and the page asks again.</div>
      <div id="arena-fed-confirmed">
        {list.length ? list.map((c) => (
          <div key={c.federation} className="name-row"><code>{c.federation.slice(0, 16)}…</code>
            <button type="button" data-federation={c.federation} onClick={() => onForget(c.federation)}>Forget</button></div>))
          : <div className="muted">none</div>}
      </div>
    </>);
  }
}

// YOUR REFERRAL LINK (kanban #681, 2026-10-26: "A user may also use a referrer code and link to testnet.bitcoinarena.io. He gets 10% of
// the node's income"): this wallet's own link - its key is the player's identity key, nothing to set up - Copy, and what it earned so
// far as the page read it from the seats. Copy is the page's (it also names the program on the seats); the card says its answer.
// THREE PERSONAL INVITES (kanban #926 item 6): the referral link with a tag each, which the stats read and the page then takes out of the address
export const invites = (link) => [1, 2, 3].map((n) => `${link}${link.includes('?') ? '&' : '?'}utm_source=invite&utm_medium=referral&utm_content=tester-${n}`);
export class ReferralCard extends React.Component {
  constructor(props) { super(props); this.state = { said: '' }; }
  async copy() { this.setState({ said: await this.props.onCopy() }); }
  async share(url) {
    try {
      if (navigator.share) { await navigator.share({ title: 'Bitcoin Arena', text: 'Play on testnet with free test sats.', url }); return; }
      await navigator.clipboard.writeText(url); this.setState({ said: 'Copied.' });
    } catch { /* the sheet was closed */ }
  }
  render() {
    const { link, earned = '' } = this.props;
    return (<>
      <h3>Referral link</h3>
      <div className="muted">Share this link. For 30 days, the players who come through it pay you 10 % of the nodes' fee on every paid entry, into this wallet. It costs them nothing extra.</div>
      {link ? <div className="name-row">
        <input id="arena-referral-link" type="text" readOnly value={link} onFocus={(e) => e.target.select()} />
        <button id="arena-referral-copy" type="button" className="primary" onClick={() => this.copy()}>Copy</button>
      </div> : <div className="muted">Open or create your wallet first.</div>}
      <div className="muted" id="arena-referral-earned">{earned}</div>
      <div className="muted">{this.state.said}</div>
      {link ? <>
        <h3>Invite testers</h3>
        <div className="muted">One link for each person you invite, so you can see which invite worked. No key is in a link.</div>
        {invites(link).map((u, i) => <div className="name-row" key={u}>
          <input id={`arena-invite-${i + 1}`} type="text" readOnly aria-label={`Invite link ${i + 1}`} value={u} onFocus={(e) => e.target.select()} />
          <button type="button" onClick={() => this.share(u)}>Share</button>
        </div>)}
      </> : null}
      <a href="/referral/" target="_blank" rel="noopener" style={{ color: '#c9a8ff' }}>How the referral program works →</a>
    </>);
  }
}

// ADVANCED SETTINGS' CARDS (2026-10-16): the donation share of each paid entry, the in-game items' developers' share, the debug switch -
// each a choice the page keeps and prices by; drawn here with what the page reads
export class DonationCard extends React.Component {
  render() {
    const { pct, recipients = '', onChange } = this.props;
    return (<>
      <h3>Donation</h3>
      <div className="muted">A share of each paid entry to the protocol and game developers</div>
      <select id="arena-donation-select" aria-label="Donation" value={String(pct)} onChange={(e) => onChange(Number(e.target.value))}>
        {[0, 1, 2, 3, 4, 5].map((v) => <option key={v} value={String(v)}>{v}%</option>)}
      </select>
      <div className="muted">{recipients}</div>
    </>);
  }
}
export class ItemsShareCard extends React.Component {
  render() {
    const { share, shares = [40, 30, 20, 10, 0], lead, what = '', onChange } = this.props;
    return (<>
      <h3>In-game items</h3>
      <div className="muted">{lead}</div>
      <select id="arena-items-share-select" aria-label="In-game items: developers' share" value={String(share)} onChange={(e) => onChange(Number(e.target.value))}>
        {shares.map((v) => <option key={v} value={String(v)}>{v}%</option>)}
      </select>
      <div className="muted">{what}</div>
    </>);
  }
}
export class DebugCard extends React.Component {
  constructor(props) { super(props); this.state = { on: !!props.on }; }
  render() {
    return (<>
      <h3>Debug</h3>
      <label className="menu-row" style={{ display: 'flex', gap: 10, alignItems: 'center', cursor: 'pointer' }}>
        <input type="checkbox" id="arena-debug-feds" checked={this.state.on} onChange={(e) => { this.setState({ on: e.target.checked }); this.props.onToggle(e.target.checked); }} />
        Show every federation in the balance, with its capacity and a deposit into it</label>
    </>);
  }
}

// RESCAN FOR MISSING MONEY (kanban #595, the owner 2026-10-23: "soetwas wie Rescanning... mit 1..100% was man in der UI aktivieren
// kann wenn Geld fehlt"): every order and stake this browser made looked at again - the seats and the federation asked what is
// owed - and what is owed brought back into the wallet, its progress 1..100 %; at the end what came back, and what still waits
// and why. The page does the looking (window.ARENA_RESCAN, `onRescan(step)`); the card shows it.
export class RescanCard extends React.Component {
  constructor(props) { super(props); this.state = { busy: false, pct: 0, line: '', result: null }; }
  async run() {
    this.setState({ busy: true, pct: 1, line: 'Rescanning…', result: null });
    let result;
    try { result = await this.props.onRescan((p) => this.setState({ pct: Math.max(1, Math.min(100, p.pct | 0)), line: p.line })); }
    catch (e) { result = { line: `The rescan stopped: ${e && e.message ? e.message : e}`, rows: [] }; }
    this.setState({ busy: false, pct: 100, result });
  }
  render() {
    const s = this.state, r = s.result;
    return (<>
      <h3>Missing money?</h3>
      <div className="muted">Looks again at every order and stake this browser made, and brings back what is still waiting in a federation.</div>
      <button id="arena-rescan" type="button" disabled={s.busy} onClick={() => this.run()}>{s.busy ? `Rescanning… ${s.pct}%` : 'Rescan'}</button>
      {s.busy || r ? <div className="rescan-bar" role="progressbar" aria-valuenow={s.pct} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${s.pct}%` }} /></div> : null}
      <div className="muted" id="arena-rescan-line">{r ? r.line : s.line}</div>
      {r && r.rows && r.rows.length ? <ul className="rescan-rows" id="arena-rescan-rows">{r.rows.map((x) => <li key={x.key}>{x.text}</li>)}</ul> : null}
    </>);
  }
}
