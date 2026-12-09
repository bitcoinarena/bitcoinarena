// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3803 (feedback #580): each tab of a browser is a separate player. Settings' name card says so under the name, with the
// other open tabs' players when the page hands them (index.html: note = ARENA_TAB_PLAYERS.hint()); no note, no line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NameCard } from '../dist/test/settings.mjs';

const html = (props) => renderToStaticMarkup(React.createElement(React.Fragment, null, new NameCard(props).render()));

test('#3803 the name card says each tab is a separate player, under the name', () => {
  const note = 'Each tab of this browser is a separate player with its own name and reports. Your balance is shared. Your other open tab plays as calm-heron-0007.';
  const h = html({ current: 'brave-otter-0042', note, onUpdate: () => '' });
  assert.ok(h.includes('<div class="muted" id="arena-name-tabs">' + note + '</div>'));
  assert.ok(h.indexOf('id="arena-name-tabs"') > h.indexOf('id="arena-name-update"'), 'below the field');
});

test('#3803 without a note the card is as before', () => {
  assert.ok(!html({ current: 'brave-otter-0042', onUpdate: () => '' }).includes('arena-name-tabs'));
});
