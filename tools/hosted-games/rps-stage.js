// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ROCK PAPER SCISSORS' 3D TABLE IN THE HOSTED CLIENT (kanban #5122, owner playtest 2026-12-15: "no 3D hands any more"): the stage of the
// in-page client version 14 (packages/rock-paper-scissors/client/index-v14.html, createStage: the two hands, the pump, the reveal and each
// move's strike, the 3D hands on the move buttons), carried over as it is. Only its loading differs: v14 fetched three.js from a CDN and
// imported it from a blob, which the play policy forbids (scripts only from the node's /asset/, hosted-client.js playCsp) - here three.js
// is the client's own pinned asset (lib/three-0.160.0.js, the same r160 build v14 pinned, as a classic script that sets window.THREE),
// loaded before this one. No WebGL, or no three.js: create() throws and the client plays with its plain buttons.
//
//   window.ARENA_RPS_STAGE.create() -> { box, show(state), shoot(mine, theirs), preview(i), iconHover(i), iconChosen(i), attachIcons(row, slots),
//                                        celebrate(), strikeIn(), busy, shown, probe, bench() }
(function () {
  'use strict';
  var W = window;
  function createStage(THREE) {
    const box = document.createElement('div'); box.className = 'stage';
    const canvas = document.createElement('canvas'); box.append(canvas);
    const ov = document.createElement('div'); ov.className = 'ov'; box.append(ov);
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(3, window.devicePixelRatio || 1));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.3;
    renderer.localClippingEnabled = true;
    const scene = new THREE.Scene();
    scene.fog = new THREE.Fog(0x1a0f33, 16, 34);
    const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 60);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const room = new THREE.Scene();
    room.add(new THREE.Mesh(new THREE.SphereGeometry(20, 24, 12), new THREE.MeshBasicMaterial({ color: 0x0a0f1c, side: THREE.BackSide })));
    const panel = (color, pos, w, h) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide })); m.position.set(...pos); m.lookAt(0, 0, 0); room.add(m); };
    panel(0xffffff, [0, 8, 6], 10, 4); panel(0xff9a3c, [-9, 2, -2], 4, 8); panel(0x4aa3ff, [9, 2, -2], 4, 8); panel(0x8899bb, [0, -6, 8], 12, 2);
    scene.environment = pmrem.fromScene(room, 0.03).texture;

    scene.add(new THREE.HemisphereLight(0x9cbcff, 0x20120a, 0.55));
    const key = new THREE.DirectionalLight(0xffffff, 1.7); key.position.set(2.5, 6, 7); scene.add(key);
    const rimL = new THREE.PointLight(0xff8a1c, 26, 12, 2); rimL.position.set(-3.2, 1.6, -2.4); scene.add(rimL);
    const rimR = new THREE.PointLight(0x3c8cff, 26, 12, 2); rimR.position.set(3.2, 1.6, -2.4); scene.add(rimR);

    const FLOOR_Y = -1.25;
    const floor = new THREE.Mesh(new THREE.CircleGeometry(6, 64), new THREE.MeshStandardMaterial({ color: 0x0c1220, roughness: 0.5, metalness: 0.5, envMapIntensity: 0.35 }));
    floor.rotation.x = -Math.PI / 2; floor.position.y = FLOOR_Y; scene.add(floor);
    const ringOf = (color, x) => {
      const m = new THREE.Mesh(new THREE.RingGeometry(0.95, 1.07, 72), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false }));
      m.rotation.x = -Math.PI / 2; m.position.set(x, FLOOR_Y + 0.01, 0); scene.add(m); return m;
    };
    const ringMe = ringOf(0xff9a2e, -1.55), ringThem = ringOf(0x4c9dff, 1.55);
    const line = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 0.03), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.25, blending: THREE.AdditiveBlending, depthWrite: false }));
    line.rotation.x = -Math.PI / 2; line.position.y = FLOOR_Y + 0.012; scene.add(line);

    const dot = (() => { const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d');
      const r = g.createRadialGradient(32, 32, 0, 32, 32, 32); r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(0.35, 'rgba(255,255,255,0.45)'); r.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = r; g.fillRect(0, 0, 64, 64); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t; })();
    const DUST = 160;
    const dustGeo = new THREE.BufferGeometry();
    const dustPos = new Float32Array(DUST * 3), dustSpeed = new Float32Array(DUST);
    for (let i = 0; i < DUST; i++) { dustPos[i * 3] = (Math.random() - 0.5) * 12; dustPos[i * 3 + 1] = FLOOR_Y + Math.random() * 6; dustPos[i * 3 + 2] = -5 + Math.random() * 6; dustSpeed[i] = 0.08 + Math.random() * 0.25; }
    dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
    { const dc = new Float32Array(DUST * 3), c = new THREE.Color(); const P = [0xff3cac, 0x2bd2ff, 0xffc93c, 0x9d4edd, 0x3cff9e, 0xff7a3c]; for (let i = 0; i < DUST; i++) { c.setHex(P[i % P.length]); dc.set([c.r, c.g, c.b], i * 3); } dustGeo.setAttribute('color', new THREE.BufferAttribute(dc, 3)); }
    const dust = new THREE.Points(dustGeo, new THREE.PointsMaterial({ size: 0.09, map: dot, vertexColors: true, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false }));
    scene.add(dust);

    const PAL = [0xff3cac, 0x2bd2ff, 0xffc93c, 0x9d4edd, 0x3cff9e, 0xff7a3c];
    scene.add(camera);
    const sky = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({ depthWrite: false, depthTest: false,
      uniforms: { uT: { value: 0 }, uFlash: { value: 0 }, uAspect: { value: 1 } },
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `varying vec2 vUv; uniform float uT, uFlash, uAspect;
        vec3 pal(float k) { return 0.5 + 0.5 * cos(6.2831 * (vec3(0.0, 0.33, 0.67) + k)); }
        float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        void main() {
          vec2 uv = vUv; vec2 p = (uv - 0.5) * vec2(uAspect, 1.0);
          vec3 col = mix(vec3(0.13, 0.04, 0.26), vec3(0.03, 0.12, 0.3), uv.y);
          vec3 bc[5]; bc[0] = vec3(1.0, 0.24, 0.67); bc[1] = vec3(0.17, 0.82, 1.0); bc[2] = vec3(1.0, 0.62, 0.12); bc[3] = vec3(0.6, 0.3, 1.0); bc[4] = vec3(0.2, 1.0, 0.62);
          for (int i = 0; i < 5; i++) { float fi = float(i);
            vec2 c = vec2(sin(uT * 0.17 * (1.0 + fi * 0.31) + fi * 1.7) * 0.62 * uAspect, cos(uT * 0.13 * (1.0 + fi * 0.23) + fi * 2.3) * 0.33 + 0.12);
            float d = length(p - c); col += bc[i] * 0.62 * exp(-d * d * 5.0); }
          float beam = pow(max(0.0, sin(p.x * 3.2 + uT * 0.8 + sin(p.y * 2.0 + uT * 0.35) * 1.4)), 20.0) * (1.0 - uv.y * 0.4);
          col += vec3(1.0, 0.9, 1.0) * beam * 0.16;
          vec2 g = uv * vec2(uAspect, 1.0) * 46.0; vec2 id = floor(g); vec2 f = fract(g) - 0.5; float h = hash(id);
          if (h > 0.84) { float tw = 0.5 + 0.5 * sin(uT * (2.0 + h * 6.0) + h * 40.0);
            float st = smoothstep(0.13, 0.0, length(f + vec2(hash(id + 3.1) - 0.5, hash(id + 7.7) - 0.5) * 0.6)); col += pal(h * 3.0) * st * tw * 1.3; }
          col += uFlash * vec3(1.0, 0.92, 0.8) * 0.55;
          gl_FragColor = vec4(col, 1.0);
        }` }));
    sky.renderOrder = -10; sky.position.z = -18; sky.frustumCulled = false; camera.add(sky);
    const TOY_GEOS = [new THREE.TorusGeometry(0.28, 0.1, 20, 48), new THREE.IcosahedronGeometry(0.3, 0), new THREE.OctahedronGeometry(0.32, 0),
      new THREE.TorusKnotGeometry(0.2, 0.07, 96, 12), new THREE.CylinderGeometry(0.3, 0.3, 0.07, 40), new THREE.DodecahedronGeometry(0.28, 0)];
    const toys = Array.from({ length: 18 }, (_, i) => {
      const c = PAL[i % PAL.length];
      const m = new THREE.Mesh(TOY_GEOS[i % TOY_GEOS.length], new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: 0.45, roughness: 0.3, metalness: 0.15, flatShading: i % 6 === 1 || i % 6 === 2 || i % 6 === 5 }));
      m.position.set((Math.random() - 0.5) * 15, -0.3 + Math.random() * 4.6, -11 + Math.random() * 7);
      m.userData = { spin: new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(2), bob: Math.random() * 6, drift: (Math.random() - 0.5) * 0.4, y: m.position.y };
      m.scale.setScalar(0.7 + Math.random() * 0.8); scene.add(m); return m;
    });
    const halos = [[3.4, 0.035, 0xff3cac, 0.5], [4.3, 0.028, 0x2bd2ff, -0.35]].map(([r, w, c, sp]) => {
      const m = new THREE.Mesh(new THREE.TorusGeometry(r, w, 12, 200), new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.75, blending: THREE.AdditiveBlending, depthWrite: false }));
      m.position.set(0, 0.9, -5.5); m.userData.sp = sp; scene.add(m); return m; });
    const ripple = new THREE.Mesh(new THREE.CircleGeometry(6, 96), new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { uT: { value: 0 }, uPulse: { value: 0 } },
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `varying vec2 vUv; uniform float uT, uPulse;
        vec3 pal(float k) { return 0.5 + 0.5 * cos(6.2831 * (vec3(0.0, 0.33, 0.67) + k)); }
        void main() { float r = length(vUv - 0.5) * 2.0; float w = sin(r * 26.0 - uT * 2.6) * 0.5 + 0.5;
          float a = pow(w, 8.0) * (1.0 - smoothstep(0.55, 1.0, r)) * (0.22 + uPulse * 0.6);
          gl_FragColor = vec4(pal(r * 0.9 - uT * 0.12) * a, a); }` }));
    ripple.rotation.x = -Math.PI / 2; ripple.position.y = -1.245; scene.add(ripple);
    let shake = 0, flash = 0, pulse = 0;
    const kick = (power) => { shake = Math.max(shake, power); flash = Math.max(flash, power * 1.4); pulse = Math.max(pulse, power * 2.5); };
    const confetti = (n = 260) => {
      const g = new THREE.BufferGeometry(), pos = new Float32Array(n * 3), col = new Float32Array(n * 3), v = [];
      const c = new THREE.Color();
      for (let i = 0; i < n; i++) { pos.set([(Math.random() - 0.5) * 5, 3.2 + Math.random() * 1.5, (Math.random() - 0.5) * 2], i * 3); c.setHex(PAL[i % PAL.length]); col.set([c.r, c.g, c.b], i * 3); v.push(new THREE.Vector3((Math.random() - 0.5) * 2.4, -1 - Math.random() * 2, (Math.random() - 0.5))); }
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      const m = new THREE.Points(g, new THREE.PointsMaterial({ size: 0.13, vertexColors: true, transparent: true, depthWrite: false }));
      scene.add(m); fx.push({ t: 0, life: 3.0, step(dt, t) { const a = g.attributes.position.array; for (let i = 0; i < n; i++) { a[i * 3] += (v[i].x + Math.sin(t * 12 + i) * 0.6) * dt; a[i * 3 + 1] += v[i].y * dt; a[i * 3 + 2] += v[i].z * dt; } g.attributes.position.needsUpdate = true; m.material.opacity = 1 - Math.max(0, t - 0.7) / 0.3; }, end() { scene.remove(m); g.dispose(); m.material.dispose(); } });
    };

    const FINGERS = [{ y: 0.345, len: [0.36, 0.24, 0.2], r: 0.138 }, { y: 0.113, len: [0.4, 0.27, 0.21], r: 0.146 },
      { y: -0.119, len: [0.37, 0.25, 0.2], r: 0.138 }, { y: -0.34, len: [0.29, 0.2, 0.17], r: 0.122 }];
    const POSES = {
      idle: { f: [[0.3, 0.35, 0.2, 0.07], [0.3, 0.35, 0.2, 0], [0.35, 0.4, 0.25, -0.06], [0.4, 0.45, 0.3, -0.12]], t: [0.7, 0.25, 0.2] },
      rock: { f: [[1.5, 1.75, 1.25, 0], [1.5, 1.75, 1.25, 0], [1.5, 1.75, 1.25, 0], [1.45, 1.75, 1.25, 0]], t: [-0.25, 0.85, 0.55] },
      paper: { f: [[0, 0.04, 0.02, 0.1], [0, 0.03, 0.02, 0.02], [0, 0.04, 0.02, -0.06], [0.02, 0.05, 0.03, -0.15]], t: [0.95, 0.05, 0.05] },
      scissors: { f: [[0, 0.03, 0.02, 0.26], [0, 0.03, 0.02, -0.22], [1.5, 1.75, 1.25, 0], [1.45, 1.75, 1.25, 0]], t: [-0.15, 0.85, 0.6] },
    };
    const NAMES = ['rock', 'paper', 'scissors'];
    const SDF_VERT = `out vec3 vLocal; void main() { vLocal = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
    const SDF_FRAG = `
      precision highp float;
      in vec3 vLocal;
      layout(location = 0) out highp vec4 outColor;
      uniform vec3 uA[14]; uniform vec3 uB[14]; uniform vec2 uR[14]; uniform vec3 uU[14];
      uniform float uPix;
      uniform vec4 uChain[5];
      uniform vec3 uColor; uniform vec3 uGlow; uniform float uOpacity;
      uniform vec4 uCut; uniform float uCutOn;
      uniform vec3 uBoxMin; uniform vec3 uBoxMax;
      uniform mat4 uInvModel; uniform mat4 uModel; uniform mat4 uView; uniform mat4 uProj;
      uniform vec3 uRimL; uniform vec3 uRimR;
      float smin(float a, float b, float k) { float h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * k * 0.25; }
      float sdRoundCone(vec3 p, vec3 a, vec3 b, float r1, float r2) {
        vec3 ba = b - a; float l2 = dot(ba, ba); float rr = r1 - r2; float a2 = l2 - rr * rr; float il2 = 1.0 / l2;
        vec3 pa = p - a; float y = dot(pa, ba); float z = y - l2; vec3 xv = pa * l2 - ba * y; float x2 = dot(xv, xv);
        float y2 = y * y * l2; float z2 = z * z * l2; float k = sign(rr) * rr * rr * x2;
        if (sign(z) * a2 * z2 > k) return sqrt(x2 + z2) * il2 - r2;
        if (sign(y) * a2 * y2 < k) return sqrt(x2 + y2) * il2 - r1;
        return (sqrt(x2 * a2 * il2) + y * rr) * il2 - r1;
      }
      float sdEllipsoid(vec3 p, vec3 r) { float k0 = length(p / r); float k1 = length(p / (r * r)); return k0 * (k0 - 1.0) / k1; }
      float sdRoundBox(vec3 p, vec3 b, float r) { vec3 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0) - r; }
      float palm(vec3 p) {
        float u = smoothstep(0.0, 1.0, clamp((p.x + 0.45) / 0.9, 0.0, 1.0));
        vec3 q = p; q.y /= mix(0.8, 1.0, u); q.z -= 0.025 * cos(q.y * 2.6);
        float d = sdRoundBox(q, vec3(0.37, 0.43, 0.135), 0.13) * 0.85;
        d = smin(d, sdEllipsoid(p - vec3(-0.12, 0.27, -0.05), vec3(0.33, 0.2, 0.19)), 0.14);
        d = smin(d, sdEllipsoid(p - vec3(-0.18, -0.22, -0.04), vec3(0.27, 0.19, 0.15)), 0.12);
        vec3 w = p; w.z *= 1.3;
        d = smin(d, sdRoundCone(w, vec3(-0.3, 0.0, 0.0), vec3(-1.05, 0.0, 0.0), 0.27, 0.25) * 0.8, 0.16);
        if (p.x < 0.75 && p.z > -0.05 && abs(p.y) < 0.7) {
          for (int c = 0; c < 4; c++) { vec3 kn = uA[c * 3] + uU[c * 3] * uR[c * 3].x * 0.3;
            d = smin(d, sdRoundCone(p, kn + uU[c * 3] * 0.02, vec3(-0.28, kn.y * 0.45, 0.13), 0.017, 0.012), 0.09); }
        }
        return d;
      }
      float chain(vec3 p, int c, float d) {
        vec4 s = uChain[c];
        if (length(p - s.xyz) - s.w > d + 0.12) return d;
        int n0 = c * 3, n = c == 4 ? 2 : 3;
        float f = 1e5;
        for (int i = 0; i < 3; i++) { if (i >= n) break; int k = n0 + i; f = smin(f, sdRoundCone(p, uA[k], uB[k], uR[k].x, uR[k].y), 0.035);
          if (i > 0) f = smin(f, length(p - uA[k] - uU[k] * uR[k].x * 0.12) - uR[k].x * 0.99, 0.05); }
        if (c < 4) {
          vec3 kn = uA[n0] + uU[n0] * uR[n0].x * 0.3;
          f = smin(f, length(p - kn) - uR[n0].x * 0.95, 0.08);
        }
        return smin(d, f, c == 4 ? 0.14 : 0.09);
      }
      float map(vec3 p) {
        float d = palm(p);
        for (int c = 0; c < 5; c++) d = chain(p, c, d);
        if (uCutOn > 0.5) d = max(d, -(dot(uCut.xyz, p) + uCut.w));
        return d;
      }
      vec3 normalAt(vec3 p) {
        const vec2 e = vec2(0.0015, -0.0015);
        return normalize(e.xyy * map(p + e.xyy) + e.yyx * map(p + e.yyx) + e.yxy * map(p + e.yxy) + e.xxx * map(p + e.xxx));
      }
      void main() {
        vec3 ro = (uInvModel * vec4(cameraPosition, 1.0)).xyz;
        vec3 rd = normalize(vLocal - ro);
        vec3 t0 = (uBoxMin - ro) / rd, t1 = (uBoxMax - ro) / rd;
        vec3 tn = min(t0, t1), tf = max(t0, t1);
        float tNear = max(max(max(tn.x, tn.y), tn.z), 0.0), tFar = min(min(tf.x, tf.y), tf.z);
        float t = tNear; bool hit = false; vec3 p;
        float minR = 1e9, tMin = t;
        for (int i = 0; i < 72; i++) {
          p = ro + rd * t; float d = map(p);
          float r = d / (uPix * t); if (r < minR) { minR = r; tMin = t; }
          if (d < 0.25 * uPix * t) { hit = true; break; }
          t += d * 0.96; if (t > tFar) break;
        }
        float cover = 1.0;
        if (!hit) { if (minR > 1.0) discard; p = ro + rd * tMin; cover = 1.0 - clamp(minR, 0.0, 1.0); }
        vec3 n = normalAt(p);
        { vec3 q = p * 95.0; vec3 g = vec3(sin(q.x + sin(q.y * 1.3)), sin(q.y * 1.1 + sin(q.z * 0.9)), sin(q.z * 1.2 + sin(q.x * 0.8)));
          n = normalize(n + g * 0.007); }
        float ao = 0.0; for (int i = 1; i <= 3; i++) { float h = 0.04 * float(i); ao += (h - map(p + n * h)) / h; }
        ao = clamp(1.0 - ao * 0.28, 0.35, 1.0);
        vec3 pw = (uModel * vec4(p, 1.0)).xyz;
        vec3 nw = normalize(transpose(inverse(mat3(uModel))) * n);
        vec3 v = normalize(cameraPosition - pw);
        vec3 key = normalize(vec3(2.5, 6.0, 7.0));
        float wrap = clamp((dot(nw, key) + 0.45) / 1.45, 0.0, 1.0) * 0.92;
        vec3 hemi = mix(vec3(0.14, 0.09, 0.07), vec3(0.3, 0.35, 0.47), nw.y * 0.5 + 0.5);
        vec3 h = normalize(key + v);
        float spec = pow(max(dot(nw, h), 0.0), 40.0) * 0.16 + pow(max(dot(nw, h), 0.0), 8.0) * 0.03;
        float fres = pow(1.0 - max(dot(nw, v), 0.0), 3.0);
        vec3 lL = normalize(uRimL - pw), lR = normalize(uRimR - pw);
        vec3 rim = vec3(1.0, 0.55, 0.15) * pow(max(dot(nw, lL), 0.0), 2.0) * 0.9 + vec3(0.25, 0.55, 1.0) * pow(max(dot(nw, lR), 0.0), 2.0) * 0.9;
        float nail = 0.0, crease = 0.0;
        for (int c = 0; c < 5; c++) {
          int k = c == 4 ? 13 : c * 3 + 2; vec3 dir = normalize(uB[k] - uA[k]); float r = uR[k].y;
          vec3 q = p - uB[k]; float along = dot(q, dir); float hh = dot(q, uU[k]); float side = length(q - dir * along - uU[k] * hh);
          vec3 ab = uB[k] - uA[k]; float tt = clamp(dot(p - uA[k], ab) / dot(ab, ab), 0.0, 1.0); float onBone = 1.0 - smoothstep(r * 1.15, r * 1.45, length(p - uA[k] - ab * tt));
          nail = max(nail, onBone * smoothstep(-r * 2.3, -r * 1.7, along) * (1.0 - smoothstep(r * 0.2, r * 0.6, along)) * (1.0 - smoothstep(r * 0.5, r * 0.72, side)) * smoothstep(r * 0.2, r * 0.5, hh));
        }
        for (int k = 0; k < 14; k++) {
          if (k == 0 || k == 3 || k == 6 || k == 9 || k == 12) continue;
          vec3 dir = normalize(uB[k] - uA[k]); float along = dot(p - uA[k], dir); float hh = dot(p - uA[k], uU[k]);
          float near = 1.0 - smoothstep(uR[k].x * 1.1, uR[k].x * 1.4, length(p - uA[k] - dir * along));
          crease = max(crease, near * exp(-along * along / 0.00009) * smoothstep(0.0, 0.06, hh));
        }
        float rimN = nail * (1.0 - nail) * 4.0;
        vec3 skin = mix(uColor, uColor * 0.55 + vec3(0.46, 0.4, 0.42), nail) * (1.0 - crease * 0.3) * (1.0 - rimN * 0.22);
        spec += nail * pow(max(dot(nw, h), 0.0), 120.0) * 1.2;
        vec3 sss = uColor * vec3(1.0, 0.45, 0.3) * (1.0 - wrap) * 0.18;
        vec3 col = skin * (wrap * 1.05 + hemi) * ao + sss + rim * (0.12 + fres * 0.45) * ao + spec + fres * 0.05 * hemi + uGlow;
        col = (col * (2.51 * col + 0.03)) / (col * (2.43 * col + 0.59) + 0.14);
        outColor = vec4(pow(clamp(col, 0.0, 1.0), vec3(1.0 / 2.2)), uOpacity * cover);
        vec4 clip = uProj * uView * vec4(pw, 1.0);
        gl_FragDepth = clip.z / clip.w * 0.5 + 0.5;
      }`;
    const BOX_MIN = new THREE.Vector3(-1.2, -0.85, -0.85), BOX_MAX = new THREE.Vector3(1.7, 1.15, 0.7);
    const boxGeo = (() => { const g = new THREE.BoxGeometry(BOX_MAX.x - BOX_MIN.x, BOX_MAX.y - BOX_MIN.y, BOX_MAX.z - BOX_MIN.z); g.translate((BOX_MAX.x + BOX_MIN.x) / 2, (BOX_MAX.y + BOX_MIN.y) / 2, (BOX_MAX.z + BOX_MIN.z) / 2); return g; })();
    const vp = new THREE.Vector4();
    const sdfCamera = (m, mesh, camera, renderer) => { const U = m.uniforms; if (renderer) { renderer.getCurrentViewport(vp); U.uPix.value = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / Math.max(1, vp.w); } U.uModel.value.copy(mesh.matrixWorld); U.uInvModel.value.copy(mesh.matrixWorld).invert(); U.uView.value.copy(camera.matrixWorldInverse); U.uProj.value.copy(camera.projectionMatrix); };
    const bindSdf = (m) => { Object.defineProperty(m, 'opacity', { get: () => m.uniforms.uOpacity.value, set: (v) => { m.uniforms.uOpacity.value = v; }, configurable: true }); m.color = m.uniforms.uColor.value; m.isSdf = true; return m; };
    const sdfMaterial = (skin, glow) => bindSdf(new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: SDF_VERT, fragmentShader: SDF_FRAG, side: THREE.BackSide, transparent: true, depthWrite: true,
      uniforms: { uA: { value: Array.from({ length: 14 }, () => new THREE.Vector3()) }, uB: { value: Array.from({ length: 14 }, () => new THREE.Vector3()) },
        uR: { value: Array.from({ length: 14 }, () => new THREE.Vector2(0.1, 0.1)) }, uU: { value: Array.from({ length: 14 }, () => new THREE.Vector3(0, 0, 1)) }, uPix: { value: 0.002 }, uChain: { value: Array.from({ length: 5 }, () => new THREE.Vector4(0, 0, 0, 1)) },
        uColor: { value: new THREE.Color(skin) }, uGlow: { value: new THREE.Color(glow) }, uOpacity: { value: 1 },
        uCut: { value: new THREE.Vector4(0, 1, 0, 0) }, uCutOn: { value: 0 }, uBoxMin: { value: BOX_MIN.clone() }, uBoxMax: { value: BOX_MAX.clone() },
        uInvModel: { value: new THREE.Matrix4() }, uModel: { value: new THREE.Matrix4() }, uView: { value: new THREE.Matrix4() }, uProj: { value: new THREE.Matrix4() }, uRimL: { value: new THREE.Vector3(-3.2, 1.6, -2.4) }, uRimR: { value: new THREE.Vector3(3.2, 1.6, -2.4) } } }));
    const sleeveGeo = new THREE.CylinderGeometry(0.38, 0.4, 1.4, 64, 1, false);
    const rimGeo = new THREE.TorusGeometry(0.39, 0.06, 24, 96);
    const bandGeo = new THREE.TorusGeometry(0.405, 0.022, 12, 96);
    function makeHand(skin, sheen, band, side, glow) {
      const mat = sdfMaterial(skin, glow);
      const sleeveMat = new THREE.MeshStandardMaterial({ color: 0x161c2a, roughness: 0.55, metalness: 0.35 });
      const bandMat = new THREE.MeshBasicMaterial({ color: band });
      const root = new THREE.Group(), body = new THREE.Group(), hand = new THREE.Group();
      root.add(body); body.add(hand);
      const skinMesh = new THREE.Mesh(boxGeo, mat); skinMesh.frustumCulled = false; hand.add(skinMesh);
      const sleeve = new THREE.Mesh(sleeveGeo, sleeveMat); sleeve.rotation.z = Math.PI / 2; sleeve.scale.set(1, 1, 0.8); sleeve.position.x = -1.75; hand.add(sleeve);
      const rim = new THREE.Mesh(rimGeo, sleeveMat); rim.rotation.y = Math.PI / 2; rim.scale.set(1, 0.8, 1); rim.position.x = -1.06; hand.add(rim);
      const cuff = new THREE.Mesh(bandGeo, bandMat); cuff.rotation.y = Math.PI / 2; cuff.scale.set(1, 0.8, 1); cuff.position.x = -1.2; hand.add(cuff);
      const bones = [];
      const fingers = FINGERS.map((spec) => {
        const base = new THREE.Group(); base.position.set(0.36, spec.y * 0.98, 0.0); hand.add(base);
        const joints = []; let parent = base, at = 0;
        spec.len.forEach((l, k) => {
          const j = new THREE.Group(); j.position.x = at; parent.add(j);
          const r1 = spec.r * [1.04, 0.98, 0.94][k], r2 = spec.r * [0.98, 0.94, 0.84][k];
          bones.push({ j, len: l, r1, r2 }); joints.push(j); parent = j; at = l;
        });
        return joints;
      });
      const thumbBase = new THREE.Group(); thumbBase.position.set(-0.06, 0.4, -0.03); hand.add(thumbBase);
      const t1 = new THREE.Group(); thumbBase.add(t1); const t2 = new THREE.Group(); t2.position.x = 0.32; t1.add(t2);
      bones.push({ j: t1, len: 0.32, r1: 0.15, r2: 0.13 }, { j: t2, len: 0.27, r1: 0.13, r2: 0.105 });
      const inv = new THREE.Matrix4(), m = new THREE.Matrix4(), va = new THREE.Vector3(), vb = new THREE.Vector3();
      skinMesh.onBeforeRender = (renderer, sc, cam) => {
        hand.updateMatrixWorld(true);
        inv.copy(hand.matrixWorld).invert();
        const U = mat.uniforms;
        bones.forEach((b, i) => {
          m.multiplyMatrices(inv, b.j.matrixWorld);
          U.uA.value[i].set(0, 0, 0).applyMatrix4(m); U.uB.value[i].set(b.len, 0, 0).applyMatrix4(m); U.uR.value[i].set(b.r1, b.r2); U.uU.value[i].set(0, 0, 1).transformDirection(m);
        });
        for (let c = 0; c < 5; c++) {
          const ks = c < 4 ? [c * 3, c * 3 + 1, c * 3 + 2] : [12, 13];
          va.set(0, 0, 0); ks.forEach((k) => va.add(U.uA.value[k]).add(U.uB.value[k])); va.multiplyScalar(1 / (ks.length * 2));
          let r = 0; ks.forEach((k) => { r = Math.max(r, va.distanceTo(U.uA.value[k]) + U.uR.value[k].x, va.distanceTo(U.uB.value[k]) + U.uR.value[k].y); });
          U.uChain.value[c].set(va.x, va.y, va.z, r);
        }
        sdfCamera(mat, skinMesh, cam, renderer);
      };
      root.scale.x = side;
      const pose = JSON.parse(JSON.stringify(POSES.idle)), target = JSON.parse(JSON.stringify(POSES.idle));
      const apply = () => {
        fingers.forEach((joints, i) => { const p = pose.f[i]; joints[0].rotation.set(0, p[0], p[3]); joints[1].rotation.y = p[1]; joints[2].rotation.y = p[2]; });
        thumbBase.rotation.set(0, 0, pose.t[0]); t1.rotation.y = pose.t[1]; t2.rotation.y = pose.t[2];
      };
      const mats = [mat];
      return { root, body, hand, mat, mats, pose, target, apply, skin: new THREE.Color(skin), skinMesh, decor: [sleeve, rim, cuff],
        set(name) { const p = POSES[name]; target.f = p.f.map((x) => x.slice()); target.t = p.t.slice(); },
        step(k) { for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) pose.f[i][j] += (target.f[i][j] - pose.f[i][j]) * k; for (let j = 0; j < 3; j++) pose.t[j] += (target.t[j] - pose.t[j]) * k; apply(); } };
    }
    const me = makeHand(0xffb15e, new THREE.Color(0xffe2bf), 0xff9a2e, 1, 0x3a1600);
    const them = makeHand(0x6fa8ff, new THREE.Color(0xd8e8ff), 0x4c9dff, -1, 0x05183a);
    const HOME = { me: new THREE.Vector3(-1.55, 0, 0), them: new THREE.Vector3(1.55, 0, 0) };
    for (const [h, at] of [[me, HOME.me], [them, HOME.them]]) { h.root.position.copy(at); h.root.rotation.set(0.3, h === me ? -0.32 : 0.32, 0); scene.add(h.root); h.apply(); }

    const cage = new THREE.Mesh(new THREE.IcosahedronGeometry(1.08, 1), new THREE.MeshBasicMaterial({ color: 0x4c9dff, wireframe: true, transparent: true, opacity: 0.12, blending: THREE.AdditiveBlending, depthWrite: false }));
    cage.position.copy(HOME.them); scene.add(cage);
    const mark = (() => { const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d');
      g.font = '800 96px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#ffffff'; g.shadowColor = '#4c9dff'; g.shadowBlur = 18; g.fillText('?', 64, 70);
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return new THREE.Sprite(new THREE.SpriteMaterial({ map: t, transparent: true, depthTest: false })); })();
    mark.scale.set(0.8, 0.8, 1); mark.position.set(HOME.them.x, 1.25, 0.4); scene.add(mark);

    const fx = [];
    const burst = (pos, color, n = 90, speed = 3.2) => {
      const g = new THREE.BufferGeometry(), p = new Float32Array(n * 3), v = [];
      for (let i = 0; i < n; i++) { p.set([pos.x, pos.y, pos.z], i * 3); const d = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.3, Math.random() - 0.5).normalize().multiplyScalar(speed * (0.4 + Math.random())); v.push(d); }
      g.setAttribute('position', new THREE.BufferAttribute(p, 3));
      const m = new THREE.Points(g, new THREE.PointsMaterial({ size: 0.12, map: dot, color, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
      scene.add(m); fx.push({ t: 0, life: 0.9, step(dt, t) { const a = g.attributes.position.array; for (let i = 0; i < n; i++) { v[i].y -= 4 * dt; a[i * 3] += v[i].x * dt; a[i * 3 + 1] += v[i].y * dt; a[i * 3 + 2] += v[i].z * dt; } g.attributes.position.needsUpdate = true; m.material.opacity = 1 - t; }, end() { scene.remove(m); g.dispose(); m.material.dispose(); } });
    };
    const shock = (pos, color) => {
      kick(0.22);
      const m = new THREE.Mesh(new THREE.RingGeometry(0.2, 0.32, 64), new THREE.MeshBasicMaterial({ color, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
      m.rotation.x = -Math.PI / 2; m.position.set(pos.x, FLOOR_Y + 0.02, pos.z); scene.add(m);
      fx.push({ t: 0, life: 0.7, step(dt, t) { const s = 1 + t * 9; m.scale.set(s, s, s); m.material.opacity = 1 - t; }, end() { scene.remove(m); m.geometry.dispose(); m.material.dispose(); } });
    };

    let halves = null;
    const cutPaper = (h, cutY) => {
      const local = [new THREE.Plane(new THREE.Vector3(0, 1, 0), -cutY), new THREE.Plane(new THREE.Vector3(0, -1, 0), cutY)];
      const parts = local.map((pl) => {
        const plane = new THREE.Plane(), made = new Map(), copy = h.root.clone(true);
        copy.traverse((o) => {
          if (!o.isMesh) return;
          if (o.material.isSdf) {
            const m = bindSdf(o.material.clone()); m.transparent = true; m.uniforms.uCutOn.value = 1; m.uniforms.uCut.value.set(pl.normal.x, pl.normal.y, pl.normal.z, pl.constant);
            o.material = m; o.onBeforeRender = (r, sc, cam) => sdfCamera(m, o, cam, r); made.set(Symbol('sdf'), m); return;
          }
          if (!made.has(o.material)) { const m = o.material.clone(); m.clippingPlanes = [plane]; m.side = THREE.DoubleSide; m.transparent = true; made.set(o.material, m); }
          o.material = made.get(o.material);
        });
        scene.add(copy); return { copy, mats: [...made.values()], plane, local: pl };
      });
      h.root.visible = false;
      const out = Math.sign(h.root.position.x) || 1;
      halves = { parts, h, v: [new THREE.Vector3(0.9 * out, 2.2, 0.5), new THREE.Vector3(0.5 * out, -0.4, 0.8)], spin: [1.6 * out, -1.1 * out], t: 0 };
    };
    const clearHalves = () => { if (!halves) return; for (const p of halves.parts) { scene.remove(p.copy); for (const m of p.mats) m.dispose(); } halves.h.root.visible = true; halves = null; };

    let seq = null;
    const ease = { out: (p) => 1 - Math.pow(1 - p, 3), inOut: (p) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2), back: (p) => { const c = 1.70158; return 1 + (c + 1) * Math.pow(p - 1, 3) + c * Math.pow(p - 1, 2); } };
    const resetHand = (h, at) => { h.body.position.set(0, 0, 0); h.body.rotation.set(0, 0, 0); h.body.scale.set(1, 1, 1); h.mat.color.copy(h.skin); h.mat.opacity = 1; h.root.position.copy(at); };
    const winnerOf = (a, b) => (a === b ? 0 : (a - b + 3) % 3 === 1 ? 1 : -1);
    const INTRO = 0.45, PUMP = 1.95, REVEAL = 0.9, LATER = (PUMP - 1.05) + (REVEAL - 0.35);
    let revealing = false;
    function shoot(mine, theirs) {
      clearHalves();
      const from = [me, them].map((h) => ({ h, pos: h.body.position.clone(), rot: h.body.rotation.clone(), scale: h.body.scale.clone(), color: h.mat.color.clone(), op: h.mat.opacity }));
      const w = winnerOf(mine, theirs);
      const win = w > 0 ? me : w < 0 ? them : null, lose = w > 0 ? them : w < 0 ? me : null;
      const winMove = w > 0 ? mine : theirs;
      const dir = (h) => (h === me ? 1 : -1);
      const tw = [], c = {};
      const lead = { at: -INTRO, dur: INTRO, update: (p) => { const e = ease.inOut(p);
        for (const f of from) { f.h.body.position.copy(f.pos).multiplyScalar(1 - e); f.h.body.rotation.set(f.rot.x * (1 - e), f.rot.y * (1 - e), f.rot.z * (1 - e)); f.h.body.scale.copy(f.scale).lerp(new THREE.Vector3(1, 1, 1), e); f.h.mat.color.copy(f.color).lerp(f.h.skin, e); f.h.mat.opacity = f.op + (1 - f.op) * e; }
        if (!c.opened) { c.opened = true; burst(new THREE.Vector3(HOME.them.x, 0.1, 0), 0x6fe3ff, 70, 2.6); kick(0.06); } } };
      tw.push({ at: 0, dur: 0.05, update: () => { me.set('rock'); them.set('rock'); } });
      tw.push({ at: 0, dur: PUMP, update: (p) => { const q = (p * 3) % 1, n = Math.min(2, Math.floor(p * 3));
        const y = p >= 1 ? 0 : q < 0.55 ? 0.62 * Math.sin((q / 0.55) * Math.PI / 2) : q < 0.75 ? 0.62 - 0.74 * Math.pow((q - 0.55) / 0.2, 2) : -0.12 * (1 - (q - 0.75) / 0.25);
        for (const h of [me, them]) { h.body.position.y = y; h.body.rotation.z = Math.max(0, y) * 0.45; }
        if (q >= 0.75 && !c['hit' + n]) { c['hit' + n] = true; kick(0.07); } } });
      tw.push({ at: 1.05, dur: 0.05, update: () => { me.set(NAMES[mine]); them.set(NAMES[theirs]); kick(0.08); burst(new THREE.Vector3(0, 0.2, 0), 0xffffff, 60, 2.4); } });
      tw.push({ at: 1.05, dur: REVEAL, update: (p) => { revealing = p < 1; const s = 1 + Math.sin(p * Math.PI) * 0.12; me.body.scale.setScalar(s); them.body.scale.setScalar(s); me.body.position.x = ease.out(p) * 0.25; them.body.position.x = ease.out(p) * 0.25; } });
      if (!win) {
        tw.push({ at: 1.55, dur: 0.5, update: (p) => { const x = Math.sin(p * Math.PI) * 0.75 + 0.25; me.body.position.x = x; them.body.position.x = x; if (p > 0.5 && !c.bumped) { c.bumped = true; burst(new THREE.Vector3(0, 0.1, 0), 0x9aa7ff, 70, 2.6); } } });
      } else if (winMove === 2) {
        tw.push({ at: 1.5, dur: 0.45, update: (p) => { const e = ease.out(p); win.body.rotation.x = e * 1.4; win.body.position.x = 0.25 + e * 1.15; win.target.f[0][3] = win.pose.f[0][3] = 0.42 * e + 0.26 * (1 - e); win.target.f[1][3] = win.pose.f[1][3] = -(0.42 * e + 0.22 * (1 - e)); } });
        tw.push({ at: 1.95, dur: 0.6, update: (p) => { const open = 0.42 * Math.abs(Math.cos(p * Math.PI * 1.5)); win.target.f[0][3] = win.pose.f[0][3] = open; win.target.f[1][3] = win.pose.f[1][3] = -open; win.body.position.x = 0.25 + 1.15 + p * 0.3;
          if (p > 0.66 && !c.cut) { c.cut = true; lose.root.updateMatrixWorld(true); cutPaper(lose, 0.0); kick(0.2); burst(new THREE.Vector3(lose.root.position.x - 0.5 * Math.sign(lose.root.position.x), 0.0, 0.4), 0xffd27a, 120, 3.6); } } });
        tw.push({ at: 2.6, dur: 0.5, update: (p) => { win.body.rotation.x = 1.4 * (1 - ease.out(p)); win.body.position.x = 1.7 - ease.out(p) * 1.2; } });
      } else if (winMove === 1) {
        tw.push({ at: 1.5, dur: 0.55, update: (p) => { const e = ease.inOut(p); win.body.position.x = 0.25 + e * 2.15; win.body.position.y = Math.sin(p * Math.PI) * 0.9 + e * 0.55; win.body.rotation.x = -e * 1.15; } });
        tw.push({ at: 2.05, dur: 0.35, update: (p) => { win.body.position.y = 0.55 - ease.out(p) * 0.32; lose.body.scale.setScalar(1 - ease.out(p) * 0.22); lose.mat.color.copy(lose.skin).lerp(new THREE.Color(0x2a3040), ease.out(p) * 0.7); if (p > 0.6 && !c.covered) { c.covered = true; shock(new THREE.Vector3(lose.root.position.x, 0, 0), 0xffffff); } } });
      } else {
        tw.push({ at: 1.5, dur: 0.4, update: (p) => { const e = ease.out(p); win.body.position.x = 0.25 + e * 1.6; win.body.position.y = e * 1.25; win.body.rotation.z = e * 0.5; } });
        tw.push({ at: 1.9, dur: 0.16, update: (p) => { win.body.position.y = 1.25 - p * 1.05; win.body.rotation.z = 0.5 - p * 0.6; if (p === 1 && !c.hit) { c.hit = true; shock(new THREE.Vector3(lose.root.position.x, 0, 0), 0xffb35c); burst(new THREE.Vector3(lose.root.position.x * 0.7, 0.3, 0.2), 0xffb35c, 120, 4); lose.set('idle'); lose.target.f[0] = [1.1, 1.3, 0.9, 0.5]; lose.target.f[1] = [1.2, 1.4, 1.0, -0.5]; } } });
        tw.push({ at: 2.06, dur: 0.6, update: (p) => { lose.body.scale.set(1 + (1 - p) * 0.1, 1 - ease.out(p) * 0.35, 1); lose.body.position.x = Math.sin(p * 40) * 0.06 * (1 - p); lose.mat.color.copy(lose.skin).lerp(new THREE.Color(0x2a3040), ease.out(p) * 0.6); } });
      }
      tw.push({ at: 3.5, dur: 0.6, update: (p) => {
        if (!c.homing) { c.homing = true; clearHalves(); }
        for (const h of [me, them]) { h.body.position.multiplyScalar(1 - ease.out(p)); h.body.rotation.x *= 1 - p; h.body.rotation.z *= 1 - p; h.body.scale.lerp(new THREE.Vector3(1, 1, 1), p); h.mat.color.lerp(h.skin, p); }
      } });
      for (const x of tw) { if (x.at === 1.05) x.at += PUMP - 1.05; else if (x.at > 1.05) x.at += LATER; }
      tw.push(lead); for (const x of tw) x.at += INTRO;
      seq = { t: 0, tw, end: 4.1 + LATER + INTRO, w };
      return w;
    }

    let want = { mine: 'idle', theirs: 'absent' }, preview = null, shownFor = null, demoMode = false;
    function show(s) {
      const mine = s.phase === 'wait' || s.phase === 'reveal' || s.phase === 'result' ? NAMES[s.move] : preview !== null ? NAMES[preview] : 'idle';
      const present = (s.here && s.here.length) || (s.phase === 'pick' ? s.joined : s.them > 0);
      // VERSION 14: reveal and result read who is across as wait does - never 'here' for a seat nobody took
      const theirs = s.phase === 'pick' ? (s.joined ? 'in' : present ? 'here' : 'absent')
        : (s.theirs !== null && s.theirs !== undefined) || s.them > 0 ? 'in' : present ? 'here' : 'absent';
      want = { mine, theirs };
      const done = (s.phase === 'reveal' || s.phase === 'result') && s.theirs !== null && s.theirs !== undefined ? { id: s.id, mine: s.move, theirs: s.theirs }
        : s.prev && s.prev.id && s.prev.theirs !== null && s.prev.theirs !== undefined && s.prev.phase === 'result' ? { id: s.prev.id, mine: s.prev.move, theirs: s.prev.theirs } : null;
      if (!demoMode && done && done.id !== shownFor && (!s.prev || !s.prev.id || done.id !== s.prev.id || Date.now() - (s.prev.closeMs || 0) < 30000)) { shownFor = done.id; console.log('[rps] the show: ' + NAMES[done.mine] + ' vs ' + NAMES[done.theirs]); shoot(done.mine, done.theirs); }
    }

    const iconRenderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    iconRenderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1)); iconRenderer.autoClear = false; iconRenderer.setClearColor(0x000000, 0);
    iconRenderer.outputColorSpace = THREE.SRGBColorSpace; iconRenderer.toneMapping = THREE.ACESFilmicToneMapping;
    const iconLayer = iconRenderer.domElement; iconLayer.className = 'hand-icons';
    const iconScene = new THREE.Scene();
    const iconCam = new THREE.PerspectiveCamera(30, 1, 0.1, 20); iconCam.position.set(0, 0.25, 3.7); iconCam.lookAt(0, 0.2, 0);
    const iconHands = NAMES.map((name) => {
      const h = makeHand(0xffb15e, new THREE.Color(0xffe2bf), 0xff9a2e, 1, 0x3a1600);
      h.decor.forEach((d) => { d.visible = false; });
      const p = POSES[name]; h.pose.f = p.f.map((x) => x.slice()); h.pose.t = p.t.slice(); h.set(name); h.apply();
      const pivot = new THREE.Group(); h.root.rotation.set(0, 0.0, Math.PI / 2); h.root.position.set(name === 'rock' ? 0.05 : 0, name === 'rock' ? -0.05 : -0.3, 0); pivot.add(h.root); pivot.visible = false; iconScene.add(pivot);
      return { h, pivot, rise: 0, hop: 0 };
    });
    let iconHover = null, iconChosen = null, iconSlots = [], layerW = 0, layerH = 0;
    const drawIcons = (dt) => {
      if (!iconLayer.isConnected || !iconSlots.length) return;
      const host = iconLayer.parentElement, hr = host.getBoundingClientRect();
      if (Math.round(hr.width) !== layerW || Math.round(hr.height) !== layerH) { layerW = Math.round(hr.width); layerH = Math.round(hr.height); iconRenderer.setSize(layerW, layerH, false); }
      iconRenderer.setScissorTest(false); iconRenderer.clear();
      iconRenderer.setScissorTest(true);
      iconHands.forEach((x, i) => {
        const slot = iconSlots[i]; if (!slot || !slot.isConnected) return;
        const now = performance.now() / 1000;
        x.rise = Math.min(1, x.rise + dt * 1.8);
        const e = x.rise < 0 ? 0 : (() => { const q = Math.max(0, Math.min(1, x.rise * 1.25 - i * 0.12)), c = 1.9; return 1 + (c + 1) * Math.pow(q - 1, 3) + c * Math.pow(q - 1, 2); })();
        x.hop += ((i === iconHover ? 1 : 0) - x.hop) * Math.min(1, dt * 10);
        const pump = i === iconChosen ? Math.abs(Math.sin(now * 7)) * 0.35 : 0;
        x.pivot.position.y = -2.4 * (1 - e) + Math.sin(now * 2.2 + i * 1.3) * 0.07 + x.hop * 0.22 + pump;
        x.pivot.rotation.y = Math.sin(now * 1.25 + i * 2.0) * 0.5 + x.hop * Math.sin(now * 9) * 0.25;
        x.pivot.rotation.z = Math.sin(now * 1.7 + i) * 0.06;
        iconHands.forEach((y) => { y.pivot.visible = y === x; });
        const r = slot.getBoundingClientRect(), vx = r.left - hr.left, vy = layerH - (r.top - hr.top) - r.height;
        iconRenderer.setViewport(vx, vy, r.width, r.height); iconRenderer.setScissor(vx, vy, r.width, r.height);
        iconRenderer.render(iconScene, iconCam);
      });
    };

    let last = performance.now(), visible = true;
    document.addEventListener('visibilitychange', () => { visible = !document.hidden; last = performance.now(); });
    const camBase = new THREE.Vector3();
    const fit = () => {
      const w = box.clientWidth || 1, h = box.clientHeight || 1;
      renderer.setSize(w, h, false); camera.aspect = w / h;
      const half = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
      const dist = Math.max(5.6, 2.85 / (half * camera.aspect));
      camera.position.set(0, 1.35 + dist * 0.06, dist); camBase.copy(camera.position); camera.lookAt(0, 0.05, 0); camera.updateProjectionMatrix();
      const skyH = 2 * 18 * half * 1.08; sky.scale.set(skyH * camera.aspect, skyH, 1); sky.material.uniforms.uAspect.value = camera.aspect;
    };
    new ResizeObserver(fit).observe(box);
    let pr = renderer.getPixelRatio(), fpsN = 0, fpsT = 0;
    const PR_FLOOR = Math.min(1.5, pr);
    window.RPS_PIXEL_RATIO = pr;
    const frame = (now) => {
      requestAnimationFrame(frame);
      if (!visible || !box.isConnected) return;
      const dt = Math.min(0.05, (now - last) / 1000); last = now;
      fpsN++; fpsT += dt;
      if (fpsT >= 1.5) { const fps = fpsN / fpsT; fpsN = 0; fpsT = 0; if (fps < 45 && !(fps > 28 && fps < 32) && pr > PR_FLOOR) {
         pr = Math.max(PR_FLOOR, pr - 0.25); renderer.setPixelRatio(pr); fit(); window.RPS_PIXEL_RATIO = pr; } }
      const t = now / 1000;
      if (seq) {
        seq.t += dt;
        for (const x of seq.tw) { const p = (seq.t - x.at) / x.dur; if (p >= 0 && !x.finished) { x.update(Math.min(1, p)); if (p >= 1) x.finished = true; } }
        if (seq.t >= seq.end) { seq = null; clearHalves(); resetHand(me, HOME.me); resetHand(them, HOME.them); }
        const glow = seq ? (seq.w > 0 ? [1, 0.3] : seq.w < 0 ? [0.3, 1] : [0.7, 0.7]) : [0.55, 0.55];
        ringMe.material.opacity += (glow[0] - ringMe.material.opacity) * 0.1; ringThem.material.opacity += (glow[1] - ringThem.material.opacity) * 0.1;
      } else {
        // VERSION 14: a move not shown is drawn as no move - the open, resting hand - never as rock
        me.set(want.mine); them.set(want.theirs === 'absent' || want.theirs === 'here' || want.theirs === 'in' ? 'idle' : want.theirs);
        me.body.position.y = Math.abs(Math.sin(t * 2.2)) * 0.12; them.body.position.y = Math.abs(Math.sin(t * 2.2 + 1.3)) * 0.12;
        me.body.rotation.z = Math.sin(t * 1.1) * 0.04; them.body.rotation.z = Math.sin(t * 1.1 + 0.8) * 0.04;
        const ghost = want.theirs === 'absent';
        for (const m of them.mats) { m.opacity += ((ghost ? 0.22 : 1) - m.opacity) * 0.1; }
        ringMe.material.opacity += (0.55 - ringMe.material.opacity) * 0.1; ringThem.material.opacity += ((ghost ? 0.15 : 0.55) - ringThem.material.opacity) * 0.1;
      }
      const intro = seq && seq.t < INTRO ? seq.t / INTRO : null;
      const caged = (!seq && want.theirs !== 'absent') || intro !== null;
      cage.visible = caged;
      if (intro !== null) { cage.scale.setScalar(1 + intro * 1.1); cage.material.opacity = 0.12 * (1 - intro); }
      else { cage.scale.setScalar(1); cage.material.opacity = 0.12; } mark.visible = caged || (!seq && want.theirs === 'absent');
      cage.rotation.y = t * 0.6; cage.rotation.x = t * 0.25;
      cage.material.color.setHex(want.theirs === 'in' ? 0x5fae94 : 0x5a7fb8);
      mark.material.opacity = 0.3 + Math.sin(t * 2) * 0.08; mark.position.y = 1.3 + Math.sin(t * 2) * 0.06;
      const k = 1 - Math.exp(-dt * (revealing ? 4.5 : 14)); me.step(k); them.step(k);
      if (halves) {
        halves.t += dt;
        halves.parts.forEach((p, i) => {
          p.copy.position.addScaledVector(halves.v[i], dt); halves.v[i].y -= 3.2 * dt; p.copy.rotation.z += halves.spin[i] * dt;
          const o = Math.max(0, 1 - Math.max(0, halves.t - 0.5) / 0.9); for (const m of p.mats) m.opacity = o;
          p.copy.updateMatrixWorld(true);
          p.plane.copy(p.local).applyMatrix4(p.copy.children[0].children[0].matrixWorld);
        });
      }
      for (let i = fx.length - 1; i >= 0; i--) { const f = fx[i]; f.t += dt; f.step(dt, Math.min(1, f.t / f.life)); if (f.t >= f.life) { f.end(); fx.splice(i, 1); } }
      const a = dustGeo.attributes.position.array;
      for (let i = 0; i < DUST; i++) { a[i * 3 + 1] += dustSpeed[i] * dt; if (a[i * 3 + 1] > FLOOR_Y + 6) a[i * 3 + 1] = FLOOR_Y; }
      dustGeo.attributes.position.needsUpdate = true;
      line.material.opacity = 0.18 + Math.sin(t * 2.2) * 0.08;
      sky.material.uniforms.uT.value = t; sky.material.uniforms.uFlash.value = flash;
      halos.forEach((m, i) => { m.rotation.x = 1.15 + Math.sin(t * 0.4 + i) * 0.12; m.rotation.z += m.userData.sp * dt; m.material.opacity = 0.55 + Math.sin(t * 2 + i * 1.7) * 0.2 + pulse * 0.4; });
      ripple.material.uniforms.uT.value = t; ripple.material.uniforms.uPulse.value = pulse;
      for (const m of toys) { const u = m.userData; m.rotation.x += u.spin.x * dt; m.rotation.y += u.spin.y * dt; m.rotation.z += u.spin.z * dt;
        m.position.y = u.y + Math.sin(t * 1.1 + u.bob) * 0.25 + pulse * 0.15; m.position.x += u.drift * dt; if (m.position.x > 8) m.position.x = -8; if (m.position.x < -8) m.position.x = 8; }
      camera.position.set(camBase.x + Math.sin(t * 0.35) * 0.28 + (Math.random() - 0.5) * shake, camBase.y + Math.sin(t * 0.5) * 0.12 + (Math.random() - 0.5) * shake, camBase.z);
      camera.lookAt(0, 0.05, 0);
      shake *= Math.exp(-dt * 7); flash *= Math.exp(-dt * 5); pulse *= Math.exp(-dt * 2.5);
      renderer.render(scene, camera);
      drawIcons(dt);
    };
    requestAnimationFrame(frame);
    const STRIKE_AT = 2.1 + LATER + INTRO;
    const bench = (n = 40) => {
      const gl = renderer.getContext(), px = new Uint8Array(4);
      const time = (f) => { f(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); const t0 = performance.now(); for (let i = 0; i < n; i++) { f(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); } return +((performance.now() - t0) / n).toFixed(2); };
      const withHands = time(() => renderer.render(scene, camera));
      me.skinMesh.visible = them.skinMesh.visible = false;
      const without = time(() => renderer.render(scene, camera));
      me.skinMesh.visible = them.skinMesh.visible = true;
      const igl = iconRenderer.getContext();
      const t0 = performance.now(); for (let i = 0; i < n; i++) { drawIcons(0.016); igl.readPixels(0, 0, 1, 1, igl.RGBA, igl.UNSIGNED_BYTE, px); }
      const icons = iconLayer.isConnected ? +((performance.now() - t0) / n).toFixed(2) : null;
      return { stageMs: withHands, stageWithoutHandsMs: without, buttonsMs: icons, pixelRatio: renderer.getPixelRatio(), size: [box.clientWidth, box.clientHeight] };
    };
    return { get probe() { return { y: +me.body.position.y.toFixed(3), curl: +me.pose.f[1][0].toFixed(3), t: seq ? +seq.t.toFixed(3) : null }; }, demo(on) { demoMode = !!on; if (on) want = { mine: 'idle', theirs: 'here' }; }, get iconRise() { return iconHands.map((x) => +x.rise.toFixed(2)); }, box, ov, show, shoot, bench, celebrate() { confetti(); kick(0.12); }, attachIcons(row, slots) { row.append(iconLayer); iconSlots = slots; } , iconHover(i) { iconHover = i; }, iconChosen(i) { iconChosen = i; }, preview(i) { preview = i; }, get busy() { return !!seq; }, get shown() { return shownFor; }, strikeIn: () => (seq ? Math.max(0, STRIKE_AT - seq.t) : 0) };
  }
  W.ARENA_RPS_STAGE = Object.freeze({
    create: function () {
      var probe = document.createElement('canvas');
      if (!(probe.getContext('webgl2') || probe.getContext('webgl'))) throw new Error('no WebGL');
      if (!W.THREE || !W.THREE.WebGLRenderer) throw new Error('three.js is not loaded');
      return createStage(W.THREE);
    }
  });
})();
