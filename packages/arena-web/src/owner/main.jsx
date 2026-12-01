// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE OWNER DASHBOARD'S REACT SCREENS, MOUNTED (kanban #564): window.ArenaOwner.mountRoles(element, { api, node }) - the page gives it its
// signed-request helpers, so the React screen uses the same owner login as the rest of the page while the screens are ported one by one.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { RolesPanel } from './RolesPanel.jsx';
import { KeySwitchPanel } from './KeySwitchPanel.jsx';
import { ServicesPanel } from './ServicesPanel.jsx';
import { AddressPanel } from './AddressPanel.jsx';
import { BondPanel } from './BondPanel.jsx';
import { SetupCard } from '../dashboard/SetupStatus.jsx';
import { CustodyPanel, LiquidityPanel } from './CustodyPanels.jsx';
import { StandingPanel, OutsideReach } from './StandingPanel.jsx';
import { UptimePanel } from '../dashboard/Uptime.jsx';
import { ReleasePanel } from './ReleasePanel.jsx';
import { PublishersPanel } from './PublishersPanel.jsx';
import { AppsPanel } from './AppsPanel.jsx';
import { NetworkAppsPanel } from './NetworkAppsPanel.jsx';
import { NetworkPanel } from './NetworkPanel.jsx';
import { NeedsPanel } from './NeedsPanel.jsx';
import { OwnerStart, OwnerMessage } from './OwnerStart.jsx';
import { OwnerArea } from './OwnerArea.jsx';
import { BondAnswer, CapacityPlea } from './BondOffer.jsx';
import { LeavePanel } from './LeavePanel.jsx';
import { WaitingDonations, DevClients } from './DonationsPanels.jsx';
import { BallotsPanel } from './BallotsPanel.jsx';
import { ContributionsPanel } from './ContributionsPanel.jsx';
import { GameDevsPanel } from './GameDevsPanel.jsx';
import { ReferrerPanel } from './ReferrerPanel.jsx';
import { RoundsPanel } from './RoundsPanel.jsx';
import { ReachCheckPanel } from './ReachCheckPanel.jsx';
import { flushSync } from 'react-dom';

export function mountRoles(element, { api, node, initial } = {}) {
  const root = createRoot(element);
  root.render(<RolesPanel api={api} node={node} initial={initial} />);
  return root;
}
// THE NODE KEY FROM THE 24 WORDS (kanban #650): optional, asked only on the owner's Check
// CONTRIBUTION AGREEMENTS (§27A.4.2, kanban #1346): each agreement of the set in force, as this node's book of counted rounds reads it
export function mountContributions(element, { api } = {}) { const root = createRoot(element); root.render(<ContributionsPanel api={api} />); return root; }
export function mountRounds(element, { api, initial } = {}) { const root = createRoot(element); root.render(<RoundsPanel api={api} initial={initial} />); return root; }
export function mountKeySwitch(element, { api, initial } = {}) { const root = createRoot(element); root.render(<KeySwitchPanel api={api} initial={initial} />); return root; }
// AND ITS ROWS HANDED ON (the 2026.1.9.11 install test: the Overview's Custody chip never turned green - onServices, which owner.html
// passes, was dropped here, so ServicesPanel never called it)
export function mountServices(element, { api, initial, onAttention, onServices } = {}) {
  const root = createRoot(element);
  root.render(<ServicesPanel api={api} initial={initial} onAttention={onAttention} onServices={onServices} />);
  return root;
}
// CHECK MY NODE (kanban #3798)
export function mountReachCheck(element, props = {}) { const root = createRoot(element); root.render(<ReachCheckPanel {...props} />); return root; }
export function mountAddress(element, { api, initial } = {}) {
  const root = createRoot(element);
  root.render(<AddressPanel api={api} initial={initial} />);
  return root;
}
// THE SETUP CARD ON THE OVERVIEW (playtest 2026-10-25: the dashboard's card "auch in der owners area")
export function mountSetup(element, { api, initial, banner } = {}) { const root = createRoot(element); root.render(<SetupCard api={api} initial={initial} banner={banner} everyMs={banner ? 15000 : 30000} />); return root; }
export function mountBond(element, { api, initial, qr, onNeed, ownerSign } = {}) {
  const root = createRoot(element);
  root.render(<BondPanel api={api} initial={initial} qr={qr} onNeed={onNeed} ownerSign={ownerSign} />);
  return root;
}
export function mountCustody(element, { api, initial } = {}) { const root = createRoot(element); root.render(<CustodyPanel api={api} initial={initial} />); return root; }
export function mountLiquidity(element, { api, initial } = {}) { const root = createRoot(element); root.render(<LiquidityPanel api={api} initial={initial} />); return root; }
// THE NODE'S UPTIME (kanban #756): the four figures, where the 24 h matters, the warning below the line - GET /uptime
export function mountUptime(element, { api, initial, onBelow } = {}) { const root = createRoot(element); root.render(<UptimePanel api={api} initial={initial} onBelow={onBelow} />); return root; }
export function mountOutsideReach(element, { api, initial, onUnreachable } = {}) { const root = createRoot(element); root.render(<OutsideReach api={api} initial={initial} onUnreachable={onUnreachable} />); return root; }   // kanban #3932
export function mountStanding(element, { api, initial, onMissed } = {}) { const root = createRoot(element); root.render(<StandingPanel api={api} initial={initial} onMissed={onMissed} />); return root; }
export function mountRelease(element, { api, initial, onNewer } = {}) { const root = createRoot(element); root.render(<ReleasePanel api={api} initial={initial} onNewer={onNewer} />); return root; }
// THE RELEASE PUBLISHERS THIS NODE TRUSTS (kanban #3929): `act(op)` one signed change, `onAsk(open)` the question still open on a node from before the list
export function mountPublishers(element, { api, act, initial, onAsk } = {}) { const root = createRoot(element); root.render(<PublishersPanel api={api} act={act} initial={initial} onAsk={onAsk} />); return root; }
export function mountApps(element, { api, initial } = {}) { const root = createRoot(element); root.render(<AppsPanel api={api} initial={initial} />); return root; }
export function mountNetworkApps(element, { api, client, onChanged } = {}) { const root = createRoot(element); root.render(<NetworkAppsPanel api={api} client={client} onChanged={onChanged} />); return root; }
export function mountNetwork(element, { api, client } = {}) { const root = createRoot(element); root.render(<NetworkPanel api={api} client={client} />); return root; }
/** The overview's list, drawn again each time the page's need() changes it (one root per element). */
export function needsInto(element, items) {
  if (!element._needsRoot) element._needsRoot = createRoot(element);
  element._needsRoot.render(<NeedsPanel items={items} />);
  return element._needsRoot;
}
// THE WAY IN (the welcome, the words, Login with Nostr, the claim) and a one-card message: each drawn fresh into the page's #view
export function mountStart(element, props) { const root = createRoot(element); root.render(<OwnerStart {...props} />); return root; }
export function mountMessage(element, props) { const root = createRoot(element); root.render(<OwnerMessage {...props} />); return root; }
// THE OWNER AREA: drawn into the page's #view at once the first time (the page then draws each panel into its place), again with each
// new need() list; a root the page made for another screen there is unmounted first
export function areaInto(element, props) {
  if (!element._react || !element._react._area) {
    if (element._react) element._react.unmount();
    element.innerHTML = ''; element._react = createRoot(element); element._react._area = true;
    flushSync(() => element._react.render(<OwnerArea {...props} />));
  } else element._react.render(<OwnerArea {...props} />);
  return element._react;
}
export function mountBondAnswer(element, props) { const root = createRoot(element); root.render(<BondAnswer {...props} />); return root; }
export function mountPlea(element, props) { const root = createRoot(element); root.render(<CapacityPlea {...props} />); return root; }
export function mountLeave(element, props) { const root = createRoot(element); root.render(<LeavePanel {...props} />); return root; }
// A PANEL DRAWN AGAIN IN THE SAME ROOT (its state kept: a form being typed keeps its words): by its kind's name
const KINDS = { WaitingDonations, DevClients, BallotsPanel, GameDevsPanel, ReferrerPanel };
export function drawInto(element, kind, props) {
  const C = KINDS[kind];
  if (!element._react || element._react._kind !== kind) {
    if (element._react) element._react.unmount();
    element.innerHTML = ''; element._react = createRoot(element); element._react._kind = kind;
  }
  element._react.render(<C {...props} />);
  return element._react;
}
// mountPublishers too (kanban #3919: #3929 added the Release publishers panel but not its mount, so owner.html's publishersPanel() threw inside
// releasePanel() and the panel never showed)
// mountRounds too (kanban #728, found by owner-react-door.test: #715 left it out, so owner.html's roundsPanel() threw and every panel
// mounted after it - the Bond section among them - stayed empty)
if (typeof window !== 'undefined') window.ArenaOwner = { areaInto, drawInto, mountKeySwitch, mountRounds, mountContributions, mountBondAnswer, mountPlea, mountLeave, mountStart, mountMessage, mountRoles, mountServices, mountAddress, mountReachCheck, mountSetup, mountBond, mountCustody, mountLiquidity, mountStanding, mountOutsideReach, mountUptime, mountRelease, mountPublishers, mountApps, mountNetworkApps, mountNetwork, needsInto };
