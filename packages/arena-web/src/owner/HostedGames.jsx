// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// EVERY GAME ON THE OWNER PAGE, HOSTED OR NOT (kanban #3935, the owner 2026-11-28: "Sicherstellen das alle nodes alle games im installer
// anzeigen"): each game with its share of the network's open rounds, whether this node can be drawn for it and why not (GET /owner/standing
// games), and each app's Hosted switch (GET /owner/plugins releaseApps, POST /owner/apps signed; the seat restarts to load the change). A game
// with many rounds this node is left out of is a red warning with the share it misses.
import React from 'react';

const pct = (x) => (typeof x === 'number' ? `${Math.round(x * 100)} %` : '-');
const word = (e) => (e === true ? 'yes' : e === null ? 'maybe' : 'no');

export class HostedGames extends React.Component {
  constructor(props) { super(props); this.state = { loaded: false, games: [], warnings: [], apps: null, busy: null, said: null, error: null, ...(props.initial || {}) }; }
  async componentDidMount() { if (!this.state.loaded && this.props.api) await this.reload(); }
  async reload() {
    let st = null, pl = null;
    try { [st, pl] = await Promise.all([this.props.api.get('/owner/standing'), this.props.api.get('/owner/plugins')]); } catch (e) { this.setState({ loaded: true, error: e.message }); return; }
    this.setState({ loaded: true, games: (st && st.games) || [], warnings: ((st && st.warnings) || []).filter((w) => w.game), apps: (pl && pl.releaseApps) || null });
  }
  async toggle(app, hosted) {
    this.setState({ busy: app, said: null, error: null });
    try {
      const r = await this.props.api.post('/owner/apps', await this.props.api.signed('apps', { app, hosted }));
      this.setState({ busy: null, apps: r.apps || this.state.apps, said: r.restarting ? 'Saved. The node restarts to load it; its advertisement names the change at the next games check (within 30 min).' : 'Nothing to change.' });
    } catch (e) { this.setState({ busy: null, error: e.message }); }
  }
  render() {
    const { loaded, games, warnings, apps, busy, said, error } = this.state;
    if (!loaded) return <p className="sub">reading the games…</p>;
    const appOf = (g) => (apps || []).find((a) => a.id === g.app) || null;
    const loose = (apps || []).filter((a) => !games.some((g) => g.app === a.id));
    return (
      <div className="card" id="hosted-games">
        {warnings.map((w, i) => <p key={i} className={w.urgent ? 'err' : 'sub'}><b>Missing {pct(w.share)} of the rounds</b>: {w.says}</p>)}
        <table style={{ width: '100%', borderCollapse: 'collapse' }}><tbody>
          <tr><th style={{ textAlign: 'left' }}>Game</th><th style={{ textAlign: 'left' }}>Share of rounds</th><th style={{ textAlign: 'left' }}>Hosted</th><th style={{ textAlign: 'left' }}>Drawn for it</th></tr>
          {games.map((g) => { const a = appOf(g); return (
            <tr key={g.name} className="game-row">
              <td>{g.title}{g.newest ? <span className="sub"> v{g.newest}</span> : null}</td>
              <td>{pct(g.share)}</td>
              <td>{g.hosted ? 'yes' : 'no'}{a ? <> <button type="button" className="mini" disabled={busy === a.id} onClick={() => this.toggle(a.id, !a.hosted)}>{a.hosted ? 'Take out' : 'Host'}</button></> : null}</td>
              <td title={g.why}><b className={g.eligible === true ? 'ok' : g.eligible === false ? 'bad' : undefined}>{word(g.eligible)}</b> <span className="sub">{g.eligible === true ? '' : g.why}</span></td>
            </tr>); })}
          {loose.map((a) => (
            <tr key={a.id} className="game-row"><td>{a.title}</td><td>-</td>
              <td>{a.hosted ? 'yes' : 'no'} <button type="button" className="mini" disabled={busy === a.id} onClick={() => this.toggle(a.id, !a.hosted)}>{a.hosted ? 'Take out' : 'Host'}</button></td><td>-</td></tr>))}
        </tbody></table>
        <p className="sub">Every game is hosted unless you take it out. A node is drawn for a game only while its advertisement names the game's newest version.</p>
        {said ? <p className="sub">{said}</p> : null}
        {error ? <p className="err">{error}</p> : null}
      </div>);
  }
}
