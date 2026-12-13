// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Prepub K-19 (kanban #4875): a headless or ssh setup must not send the setup page - and with it the seed words - through a
// Cloudflare quick tunnel unasked. The default is the 127.0.0.1 link with an `ssh -L` port forward; the tunnel only with --tunnel.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setupLinkMode, sshForwardHint } from '../src/session.js';

test('an ssh session or a Linux without a display keeps the 127.0.0.1 link by default', () => {
  const ssh = { env: { SSH_CONNECTION: '10.0.0.2 51000 10.0.0.1 22' }, platform: 'linux' };
  const m = setupLinkMode([], ssh);
  assert.equal(m.tunnel, false, 'no quick tunnel unasked');
  assert.equal(m.remote, true);
  assert.equal(setupLinkMode([], { env: {}, platform: 'linux' }).tunnel, false, 'headless Linux: no quick tunnel unasked');
  assert.equal(setupLinkMode(['--tunnel'], ssh).tunnel, true, '--tunnel still opens it when asked');
  assert.equal(setupLinkMode(['--local'], ssh).tunnel, false);
});

test('the ssh -L hint names the port and the machine the session reached', () => {
  const h = sshForwardHint({ port: 7800, env: { SSH_CONNECTION: '10.0.0.2 51000 10.0.0.1 22', USER: 'node' } });
  assert.equal(h, 'ssh -N -L 7800:127.0.0.1:7800 node@10.0.0.1');
  const h6 = sshForwardHint({ port: 7801, env: { SSH_CONNECTION: 'fe80::2 51000 fe80::1 2222', USER: 'node' } });
  assert.equal(h6, 'ssh -N -p 2222 -L 7801:127.0.0.1:7801 node@fe80::1');
  assert.match(sshForwardHint({ port: 7800, env: {}, user: 'u', host: 'box' }), /^ssh -N -L 7800:127\.0\.0\.1:7800 u@box$/);
});
