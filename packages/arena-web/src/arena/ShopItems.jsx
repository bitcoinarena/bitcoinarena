// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE SHOP'S ITEMS IN REACT (kanban #564, the Arena page): what the page's openShop drew by hand into #arena-shop .items - one row per item
// the game sells, its picture, name, what it does and its price; an owned one says so with its "Play with it" switch, any other has its Buy
// button, off while its purchase runs. The page keeps the rules and hands them over: `items` (the shop's), `owned` (what this player owns,
// read from the seats), `use` (the items chosen to play with, null = all owned), `picture(id)` (the item's SVG, the page's own),
// `what(id)`, `price(priceSat)` (the price with the player's share), `onUse(id, on)` and `onBuy(item)` (resolves when the purchase is done
// or refused), and `closed` (kanban #3699: why buying is off - no paid round of the game to read the donation sets from - or null). A class component; the class names are the page's, so its stylesheet reads it as before.
import React from 'react';

export class ShopItems extends React.Component {
  constructor(props) { super(props); this.state = { buying: new Set() }; }   // kanban #7968: every item whose purchase runs
  async buy(it) {
    const mark = (on) => this.setState((s) => { const buying = new Set(s.buying); if (on) buying.add(it.id); else buying.delete(it.id); return { buying }; });
    mark(true);
    try { await this.props.onBuy(it); } finally { mark(false); }
  }
  render() {
    const { items, owned, use, picture, what, price, onUse, closed } = this.props;
    return items.map((it) => {
      const mine = owned.some((o) => o.itemId === it.id && String(o.gameDev).toLowerCase() === it.gameDev);   // kanban #7968: the developer key, not the game's name
      const sat = String(price(it.priceSat));
      return (
        <div key={it.id} className="item" data-item={it.id}>
          <div className="pic" dangerouslySetInnerHTML={{ __html: picture(it.id) || '' }} />
          <div><div className="name">{it.name}</div><div className="what">{(what(it.id) ? what(it.id) + ' · ' : '') + sat + ' sat'}</div></div>
          <div>{mine
            ? <><div className="owned">Owned ✓</div>
              <label className="use"><input type="checkbox" checked={!use || use.includes(it.id)} onChange={(e) => onUse(it.id, e.target.checked)} />Play with it</label></>
            : <button type="button" className="buy" disabled={!!closed || this.state.buying.has(it.id)} title={closed || undefined} onClick={() => this.buy(it)}>{'Buy · ' + sat + ' sat'}</button>}
          </div>
        </div>);
    });
  }
}
