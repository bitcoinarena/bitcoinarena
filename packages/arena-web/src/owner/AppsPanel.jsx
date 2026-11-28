// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE OWNER DASHBOARD'S APPS ON THIS NODE, IN REACT (kanban #564): the games, markets and networks this node runs - each app once, at its
// newest version, the older ones it keeps for rounds that still name them folded away (kanban #553) - its developer's signed description,
// Remove for an installed one (POST /owner/plugins/remove, signed), and the update settings: update automatically, and the nodes updates
// come from (POST /owner/settings, signed). Read from GET /owner/plugins. (Found on the network / look at a node: the next slice.)
import React from 'react';
import { Button } from '../design/components.jsx';
import { SplitBar } from './GameDevsPanel.jsx';
import { HostedGames } from './HostedGames.jsx';

/** Each app once, its newest version, with the older ones under it. */
export function newestApps(list) {
  const by = new Map();
  for (const g of list || []) {
    const k = g.name || g.title || g.id, had = by.get(k);
    if (!had) { by.set(k, { ...g, older: [] }); continue; }
    if (Number(g.version || 0) > Number(had.version || 0)) by.set(k, { ...g, older: [...had.older, had] }); else had.older.push(g);
  }
  return [...by.values()];
}

/** The developer's signed description and website (https only). */
export class InfoLine extends React.Component {
  render() {
    const i = this.props.info;
    if (!i || (!i.description && !i.website)) return null;
    const site = i.website && /^https:\/\//.test(i.website) ? i.website : null;
    return <div className="sub info">{i.description || ''}{site ? <> <a href={site} target="_blank" rel="noopener noreferrer">{site.replace(/^https:\/\//, '')}</a></> : null} <span title="signed by its developer key">✓ signed</span></div>;
  }
}

export class AppsPanel extends React.Component {
  constructor(props) {
    super(props);
    this.state = { loaded: false, mine: { hosted: [], installed: [], settings: { autoUpdate: false, sources: [] } }, auto: false, sources: '', saved: false, error: null, ...(props.initial || {}) };
    this.reload = this.reload.bind(this); this.save = this.save.bind(this);
  }
  componentDidMount() { if (!this.state.loaded && this.props.api) this.reload(); }
  async reload() {
    let got = null; try { got = await this.props.api.get('/owner/plugins'); } catch { got = null; }
    // an answer without its lists (a seat still starting) keeps the empty ones
    const mine = { hosted: [], installed: [], ...(got || {}), settings: { autoUpdate: false, sources: [], ...((got && got.settings) || {}) } };
    this.setState({ loaded: true, mine, auto: !!mine.settings.autoUpdate, sources: (mine.settings.sources || []).join('\n'), saved: false });
  }
  async remove(game) {
    try { await this.props.api.post('/owner/plugins/remove', await this.props.api.signed('remove', { game })); await this.reload(); } catch (e) { this.setState({ error: e.message }); }
  }
  async save() {
    try {
      await this.props.api.post('/owner/settings', await this.props.api.signed('settings', { autoUpdate: true, sources: this.state.sources.split(/\s+/).filter(Boolean) }));
      this.setState({ saved: true, error: null });
    } catch (e) { this.setState({ error: e.message }); }
  }
  // AN APP'S SPLIT (kanban #578): the developers' shares as a bar. A new split is its developer's: under Donations, Game developers,
  // where the owner installed that developer's key (kanban #582, GameDevsPanel)
  split(g) {
    return g.split && g.split.length ? <div className="app-split"><SplitBar split={g.split} /></div> : null;
  }
  /** One app as a card (kanban #565): its name, its version, its kind, its developer's signed description, Remove or "built in". */
  card(g) {
    return (
      <div key={g.id} className="app-card" id={`app-${String(g.id).slice(0, 12)}`}>
        <div className="app-head"><span className="app-ic" aria-hidden="true">{(g.title || g.name || '?').slice(0, 1).toUpperCase()}</span>
          <b className="app-name">{g.title || g.name}</b><span className="pill">v{g.version}</span></div>
        <InfoLine info={g.info} />
        {this.split(g)}
        <div className="app-foot">
          <span className="sub">{g.installed ? 'installed here' : 'built into this node'}</span>
          {g.installed ? <button type="button" className="mini" onClick={() => this.remove(g.id)}>Remove</button> : <span className="pill on">built in</span>}
        </div>
        {g.older && g.older.length ? <details><summary className="sub">{g.older.length} older version{g.older.length === 1 ? '' : 's'} kept for rounds that still use {g.older.length === 1 ? 'it' : 'them'}</summary>
          {[...g.older].sort((x, y) => y.version - x.version).map((o) => (
            <div className="row" key={o.id}><span>{o.title || o.name} <span className="sub">v{o.version}</span></span><b>{o.installed ? <button type="button" className="mini" onClick={() => this.remove(o.id)}>Remove</button> : 'built in'}</b></div>))}</details> : null}
      </div>);
  }
  render() {
    const { loaded, mine, sources, saved, error } = this.state;
    if (!loaded) return <p className="sub">reading this node's apps…</p>;
    const apps = newestApps(mine.hosted);
    return (
      <div>
        {/* kanban #3935: every game, hosted or not, its share of the rounds and whether this node is drawn for it */}
        <h3 className="sh">Games</h3>
        <HostedGames api={this.props.api} initial={this.props.initialGames} />
        {apps.length ? <div className="app-grid">{apps.map((g) => this.card(g))}</div> : <p className="sub">No app on this node yet.</p>}
        <h3 className="sh">Updates</h3>
        <div className="settings-card">
          {/* ALWAYS ON (2026-10-26, the owner on the switch: "Should always be enabled"): no switch, the seat updates its apps every time */}
          <div className="set-row"><div><b>Apps update automatically</b><p className="sub">Newer versions from other nodes are checked, then installed.</p></div>
            <span className="pill on" id="auto-update">Always on</span></div>
          <details><summary className="sub">Where updates come from</summary>
            <label htmlFor="sources">Nodes to take updates from (one address per line; empty: the network's own nodes)</label>
            <textarea id="sources" rows="2" autoComplete="off" autoCapitalize="none" value={sources} onChange={(e) => this.setState({ sources: e.target.value, saved: false })} />
            <Button primary={!saved} onClick={this.save}>{saved ? 'Saved ✓' : 'Save'}</Button></details>
          {error ? <p className="err">{error}</p> : null}
        </div>
      </div>
    );
  }
}
