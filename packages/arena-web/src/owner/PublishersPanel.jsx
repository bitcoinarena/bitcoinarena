// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHOSE SOFTWARE RUNS ON THIS NODE (kanban #3929, spec §27A.10): the release publishers the node trusts, the one it follows (whose releases
// install by themselves), auto update on or off, a publisher added from its string (its id shown before it is added) or removed. Every
// name has its id's first 16 hex beside it: a name identifies nobody. A node installed before the list is asked once: trust Bitcoin
// Arena and take its updates, yes or no. GET /owner/publishers reads; `act(op)` posts one signed change (POST /owner/publishers).
import React from 'react';

export class PublishersPanel extends React.Component {
  constructor(props) { super(props); this.state = { loaded: false, view: null, err: '', add: '', preview: null, busy: false, ...(props.initial || {}) }; }
  async componentDidMount() { if (!this.state.loaded) await this.load(); }
  async load() {
    let v = null; try { v = await this.props.api.get('/owner/publishers'); } catch { v = null; }
    this.setState({ loaded: true, view: v && v.ok ? v : null, err: v && !v.ok ? v.why : '' });
    if (this.props.onAsk) this.props.onAsk(!!(v && v.ok && v.ask));
  }
  async act(op) {
    this.setState({ busy: true, err: '' });
    try { const r = await this.props.act(op); this.setState({ view: r && r.ok ? r : this.state.view, add: '', preview: null }); if (this.props.onAsk) this.props.onAsk(!!(r && r.ask)); }
    catch (e) { this.setState({ err: e.message }); }
    this.setState({ busy: false });
  }
  async previewAdd(text) {
    this.setState({ add: text, preview: null });
    if (!text.trim().startsWith('arena-publisher:')) return;
    try { const r = await this.props.api.get(`/owner/publishers?parse=${encodeURIComponent(text.trim())}`); this.setState({ preview: r }); } catch (e) { this.setState({ preview: { ok: false, why: e.message } }); }
  }
  question(v) {
    const b = v.bitcoinArena;
    return (
      <div className="rel-state new" id="publishers-ask">
        <b>Trust {b.name} ({b.short}) as a release publisher and take its updates automatically?</b>
        <span>This node was installed before it kept a list of publishers. It updates from {b.name} as before until you answer.</span>
        <div className="row-actions">
          <button type="button" id="publishers-yes" disabled={this.state.busy} onClick={() => this.act({ answer: true })}>Yes</button>
          <button type="button" id="publishers-no" className="ghost" disabled={this.state.busy} onClick={() => this.act({ answer: false })}>No</button>
        </div>
      </div>);
  }
  render() {
    const { loaded, view: v, err, add, preview, busy } = this.state;
    if (!loaded) return <p className="sub">reading…</p>;
    if (!v) return <p className="sub">{err || 'This node keeps no list of release publishers.'}</p>;
    return (
      <div id="publishers">
        <h3>Release publishers</h3>
        <p className="sub">A publisher signs software; your node runs only releases signed by enough keys of one publisher you trust. Which rules apply in the network is decided by the bonded nodes, never by a publisher.</p>
        {v.ask ? this.question(v) : null}
        <div className="row"><span>Installs updates by itself</span><b id="publishers-auto">{v.installsByItself ? 'yes' : 'no'}</b></div>
        {v.sentence ? <p className="sub" id="publishers-sentence">{v.sentence}</p> : null}
        <label className="check"><input type="checkbox" id="publishers-auto-update" checked={!!v.auto_update} disabled={busy} onChange={(e) => this.act({ auto_update: e.target.checked })} /> Automatic updates from the followed publisher</label>
        {v.publishers.length ? (
          <ul className="pub-list">
            {v.publishers.map((p) => (
              <li key={p.id} className={p.followed ? 'on' : ''}>
                <div><b>{p.name}</b> <code title={p.id}>{p.short}</code> {p.followed ? <span className="pill on">followed</span> : null}</div>
                <div className="sub">{p.threshold} of {p.keys} keys (key set {p.seq}){p.sources.length ? ` · offers at ${p.sources[0]}` : ' · names no source'}</div>
                <div className="row-actions">
                  {p.followed ? <button type="button" className="ghost" disabled={busy} onClick={() => this.act({ follow: null })}>Stop following</button>
                    : <button type="button" disabled={busy} onClick={() => this.act({ follow: p.id })}>Follow</button>}
                  <button type="button" className="ghost" disabled={busy} onClick={() => this.act({ remove: p.id })}>Remove</button>
                </div>
              </li>))}
          </ul>) : <p className="sub" id="publishers-empty">No publisher is trusted: no release can be installed on this node, by itself or by hand.</p>}
        <label htmlFor="publishers-add">Add a publisher (its string, arena-publisher:…)</label>
        <input id="publishers-add" type="text" spellCheck="false" autoComplete="off" value={add} onChange={(e) => this.previewAdd(e.target.value)} placeholder="arena-publisher:…" />
        {preview ? (preview.ok
          ? <p className="sub" id="publishers-preview">This is <b>{preview.name}</b>, id <code>{preview.id}</code> ({preview.genesis.threshold} of {preview.genesis.keys.length} keys). Compare the id with the one the publisher shows elsewhere before you add it.</p>
          : <p className="sub err">{preview.why}</p>) : null}
        <button type="button" id="publishers-add-go" disabled={busy || !(preview && preview.ok)} onClick={() => this.act({ add: add.trim() })}>Add</button>
        {!v.publishers.some((p) => p.bitcoinArena) ? <p className="sub">{v.bitcoinArena.name}'s string, to add it again: <code className="key">{v.bitcoinArena.string}</code></p> : null}
        {err ? <p className="sub err">{err}</p> : null}
      </div>);
  }
}
