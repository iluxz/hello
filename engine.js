// engine.js — the machine under hello. math, geometry, a webgl renderer, a
// scene graph, input, physics, audio, and a loop. no libraries, no ceremony —
// just the parts a small world needs. the world itself lives in game.js and
// never has to touch raw webgl again.

(function (global) {
'use strict';

/* ------------------------------------------------------------------- mat4 */
// column-major, the way the gpu likes it. mul(a, b) = a applied after b.
function m4id() { return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]); }

function m4mul(a, b) {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
  }
  return o;
}

function m4trans(x, y, z) { const m = m4id(); m[12] = x; m[13] = y; m[14] = z; return m; }

function m4rotX(t) {
  const c = Math.cos(t), s = Math.sin(t);
  const m = m4id(); m[5] = c; m[6] = s; m[9] = -s; m[10] = c; return m;
}
function m4rotY(t) {
  const c = Math.cos(t), s = Math.sin(t);
  const m = m4id(); m[0] = c; m[2] = -s; m[8] = s; m[10] = c; return m;
}
function m4rotZ(t) {
  const c = Math.cos(t), s = Math.sin(t);
  const m = m4id(); m[0] = c; m[1] = s; m[4] = -s; m[5] = c; return m;
}
function m4scale(x, y, z) { const m = m4id(); m[0] = x; m[5] = y; m[10] = z; return m; }

function m4persp(fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ]);
}

function hsv(h, s, v) {
  h = ((h % 1) + 1) % 1;
  const i = Math.floor(h * 6), f = h * 6 - i;
  const p = v * (1 - s), q = v * (1 - f * s), t = v * (1 - (1 - f) * s);
  return [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][i % 6];
}

/* ---------------------------------------------------------------- tweening */
function damp(a, b, k) { return a + (b - a) * Math.min(1, k); }
function easeOutCubic(p) { return 1 - Math.pow(1 - p, 3); }

/* --------------------------------------------------------------- geometry */
// procedural only. nothing in this world was ever a file.
// uvs run in world units along each face, so one texture tile = one meter of
// reality no matter how big the box is.

// project a point onto the two axes its face doesn't point along. o is the
// piece's place in the world — uvs run in world space so textures line up
// across every piece of floor in the building.
function uvFor(p, dir, o) {
  const ox = o ? o[0] : 0, oy = o ? o[1] : 0, oz = o ? o[2] : 0;
  const ax = Math.abs(dir[0]), ay = Math.abs(dir[1]), az = Math.abs(dir[2]);
  if (ax >= ay && ax >= az) return [p[2] + oz, p[1] + oy];
  if (ay >= az) return [p[0] + ox, p[2] + oz];
  return [p[0] + ox, p[1] + oy];
}

function boxGeo(w, h, d, o) {
  const x = w / 2, y = h / 2, z = d / 2;
  const p = [], n = [], u = [], idx = [];
  const faces = [
    [[-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z], [0, 0, 1]],
    [[x, -y, -z], [-x, -y, -z], [-x, y, -z], [x, y, -z], [0, 0, -1]],
    [[x, -y, z], [x, -y, -z], [x, y, -z], [x, y, z], [1, 0, 0]],
    [[-x, -y, -z], [-x, -y, z], [-x, y, z], [-x, y, -z], [-1, 0, 0]],
    [[-x, y, z], [x, y, z], [x, y, -z], [-x, y, -z], [0, 1, 0]],
    [[-x, -y, -z], [x, -y, -z], [x, -y, z], [-x, -y, z], [0, -1, 0]],
  ];
  faces.forEach((f, fi) => {
    const base = fi * 4;
    for (let i = 0; i < 4; i++) {
      p.push(f[i][0], f[i][1], f[i][2]);
      n.push(f[4][0], f[4][1], f[4][2]);
      const uv = uvFor(f[i], f[4], o);
      u.push(uv[0], uv[1]);
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  });
  return { pos: new Float32Array(p), norm: new Float32Array(n), uv: new Float32Array(u), idx: new Uint16Array(idx) };
}

function quadGeo(w, d) {
  const x = w / 2, z = d / 2;
  return {
    pos: new Float32Array([-x, 0, -z, x, 0, -z, x, 0, z, -x, 0, z]),
    norm: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
    uv: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
    idx: new Uint16Array([0, 1, 2, 0, 2, 3]),
  };
}

// a box with chamfered edges and smoothly blended normals. every edge catches
// a sliver of light — this is the difference between "a cube" and "an object".
function bevelBoxGeo(w, h, d, r, o) {
  const x = w / 2, y = h / 2, z = d / 2;
  r = Math.max(0.004, Math.min(r == null ? 0.02 : r, x * 0.98, y * 0.98, z * 0.98));
  const ix = x - r, iy = y - r, iz = z - r;
  const pos = [], norm = [], u = [], idx = [];

  const push = (p, dir) => {
    // the smooth normal points away from the nearest spot on the inner box —
    // faces get face normals, chamfers blend, corners go diagonal
    const cx = Math.max(-ix, Math.min(ix, p[0]));
    const cy = Math.max(-iy, Math.min(iy, p[1]));
    const cz = Math.max(-iz, Math.min(iz, p[2]));
    const nx = p[0] - cx, ny = p[1] - cy, nz = p[2] - cz;
    const len = Math.hypot(nx, ny, nz) || 1;
    pos.push(p[0], p[1], p[2]);
    norm.push(nx / len, ny / len, nz / len);
    const uv = uvFor(p, dir, o);
    u.push(uv[0], uv[1]);
    return pos.length / 3 - 1;
  };
  const quad = (a, b, c, e, dir) => {
    const i = push(a, dir); push(b, dir); push(c, dir); push(e, dir);
    idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
  };
  const tri = (a, b, c, dir) => {
    const i = push(a, dir); push(b, dir); push(c, dir);
    idx.push(i, i + 1, i + 2);
  };

  // 6 faces
  quad([x, -iy, -iz], [x, iy, -iz], [x, iy, iz], [x, -iy, iz], [1, 0, 0]);
  quad([-x, -iy, iz], [-x, iy, iz], [-x, iy, -iz], [-x, -iy, -iz], [-1, 0, 0]);
  quad([-ix, y, -iz], [ix, y, -iz], [ix, y, iz], [-ix, y, iz], [0, 1, 0]);
  quad([-ix, -y, iz], [ix, -y, iz], [ix, -y, -iz], [-ix, -y, -iz], [0, -1, 0]);
  quad([-ix, -iy, z], [ix, -iy, z], [ix, iy, z], [-ix, iy, z], [0, 0, 1]);
  quad([ix, -iy, -z], [-ix, -iy, -z], [-ix, iy, -z], [ix, iy, -z], [0, 0, -1]);

  // 12 edge chamfers
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
    quad([sx * x, sy * iy, -iz], [sx * x, sy * iy, iz], [sx * ix, sy * y, iz], [sx * ix, sy * y, -iz], [sx, sy, 0]);   // || z
    quad([sx * x, -iy, sy * iz], [sx * x, iy, sy * iz], [sx * ix, iy, sy * z], [sx * ix, -iy, sy * z], [sx, 0, sy]);   // || y
    quad([-ix, sx * y, sy * iz], [ix, sx * y, sy * iz], [ix, sx * iy, sy * z], [-ix, sx * iy, sy * z], [0, sx, sy]);   // || x
  }

  // 8 corner chamfers
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    tri([sx * x, sy * iy, sz * iz], [sx * ix, sy * y, sz * iz], [sx * ix, sy * iy, sz * z], [sx, sy, sz]);
  }

  return { pos: new Float32Array(pos), norm: new Float32Array(norm), uv: new Float32Array(u), idx: new Uint16Array(idx) };
}

// a tapered box: wide at the top, narrow at the foot. legs look handmade now.
function frustumBoxGeo(wTop, dTop, wBot, dBot, h, o) {
  const y = h / 2;
  const pos = [], norm = [], u = [], idx = [];
  const push = (p, n) => {
    pos.push(p[0], p[1], p[2]); norm.push(n[0], n[1], n[2]);
    const uv = uvFor(p, n, o);
    u.push(uv[0], uv[1]);
    return pos.length / 3 - 1;
  };
  const quad = (a, b, c, e, n) => {
    const i = push(a, n); push(b, n); push(c, n); push(e, n);
    idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
  };
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  for (let i = 0; i < 4; i++) {
    const [ax, az] = corners[i], [bx, bz] = corners[(i + 1) % 4];
    const a = [ax * wTop / 2, y, az * dTop / 2];
    const b = [bx * wTop / 2, y, bz * dTop / 2];
    const c = [bx * wBot / 2, -y, bz * dBot / 2];
    const e = [ax * wBot / 2, -y, az * dBot / 2];
    // the side leans, so the normal leans with it
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = e[0] - a[0], vy = e[1] - a[1], vz = e[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    const n = [-nx / len, -ny / len, -nz / len];
    quad(a, b, c, e, n);
  }
  // caps
  quad([-wTop / 2, y, -dTop / 2], [wTop / 2, y, -dTop / 2], [wTop / 2, y, dTop / 2], [-wTop / 2, y, dTop / 2], [0, 1, 0]);
  quad([-wBot / 2, -y, dBot / 2], [wBot / 2, -y, dBot / 2], [wBot / 2, -y, -dBot / 2], [-wBot / 2, -y, -dBot / 2], [0, -1, 0]);
  return { pos: new Float32Array(pos), norm: new Float32Array(norm), uv: new Float32Array(u), idx: new Uint16Array(idx) };
}

// a smooth little ball. for knobs and anything else that should look round.
function sphereGeo(r, rings, sectors) {
  rings = rings || 10; sectors = sectors || 14;
  const pos = [], norm = [], u = [], idx = [];
  for (let i = 0; i <= rings; i++) {
    const phi = Math.PI * i / rings;
    for (let j = 0; j <= sectors; j++) {
      const th = 2 * Math.PI * j / sectors;
      const nx = Math.sin(phi) * Math.cos(th), ny = Math.cos(phi), nz = Math.sin(phi) * Math.sin(th);
      pos.push(nx * r, ny * r, nz * r);
      norm.push(nx, ny, nz);
      u.push(nx * r, ny * r);
    }
  }
  for (let i = 0; i < rings; i++) {
    for (let j = 0; j < sectors; j++) {
      const a = i * (sectors + 1) + j, b = a + sectors + 1;
      idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  return { pos: new Float32Array(pos), norm: new Float32Array(norm), uv: new Float32Array(u), idx: new Uint16Array(idx) };
}

/* ----------------------------------------------------------------- shaders */
// one lit program for the world, one soft-blob program for the shadows that
// pool under things, and one for water that refuses to look like plastic.
const LIT_VS = `
attribute vec3 aPos;
attribute vec3 aNorm;
attribute vec2 aUV;
uniform mat4 uProj, uView, uModel;
varying vec3 vN, vP;
varying vec2 vUV;
void main() {
  vec4 wp = uModel * vec4(aPos, 1.0);
  vP = wp.xyz;
  vUV = aUV;
  vN = mat3(uModel[0].xyz, uModel[1].xyz, uModel[2].xyz) * aNorm;
  gl_Position = uProj * uView * wp;
}`;

const LIT_FS = `
precision mediump float;
varying vec3 vN, vP;
varying vec2 vUV;
uniform vec3 uColor, uEye, uFog, uTint;
uniform vec2 uFogRange;
uniform sampler2D uTex;
uniform float uHasTex, uTile;
void main() {
  vec3 N = normalize(vN);
  vec3 L = normalize(vec3(0.35, 0.9, 0.3));
  float lambert = max(dot(N, L), 0.0);
  float sky = 0.5 + 0.5 * N.y;
  vec3 grain = vec3(1.0);
  if (uHasTex > 0.5) grain = texture2D(uTex, vUV / uTile).rgb;
  vec3 col = uColor * grain * (0.62 + lambert * 0.42) * (0.85 + sky * 0.15);
  // a whisper of occlusion near the floor: things sit in the room, not on it
  col *= mix(0.9, 1.0, smoothstep(0.0, 1.15, vP.y));
  float dist = distance(uEye, vP);
  float fog = smoothstep(uFogRange.x, uFogRange.y, dist);
  gl_FragColor = vec4(mix(col, uFog, fog) * uTint, 1.0);
}`;

const WATER_VS = `
attribute vec3 aPos;
attribute vec2 aUV;
uniform mat4 uProj, uView, uModel;
varying vec3 vP;
varying vec2 vUV;
void main() {
  vec4 wp = uModel * vec4(aPos, 1.0);
  vP = wp.xyz;
  vUV = aUV;
  gl_Position = uProj * uView * wp;
}`;

const WATER_FS = `
precision mediump float;
varying vec3 vP;
varying vec2 vUV;
uniform vec3 uEye, uShallow, uDeep, uSky;
uniform float uTime;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
void main() {
  // two drifting sheets of ripple, in world scale
  vec2 uv = vUV * 1.7;
  float t = uTime;
  float n1 = vnoise(uv + vec2(t * 0.055, t * 0.042));
  float n2 = vnoise(uv * 2.4 - vec2(t * 0.05, t * 0.075));
  // the surface leans with the ripples
  float e = 0.09;
  float gx = vnoise(uv + vec2(e, 0.0) + vec2(t * 0.055, t * 0.042)) - n1;
  float gy = vnoise(uv + vec2(0.0, e) + vec2(t * 0.055, t * 0.042)) - n1;
  vec3 N = normalize(vec3(gx * 2.6, 1.0, gy * 2.6));
  vec3 V = normalize(uEye - vP);
  float fres = pow(1.0 - abs(dot(N, V)), 2.2);
  vec3 col = mix(uShallow, uDeep, clamp(n1 * 0.65 + n2 * 0.35, 0.0, 1.0));
  col = mix(col, uSky, fres * 0.8);
  // the sun leaves the surface in pieces
  vec3 H = normalize(normalize(vec3(0.35, 0.9, 0.3)) + V);
  float spec = pow(max(dot(N, H), 0.0), 80.0);
  col += spec * 0.5;
  gl_FragColor = vec4(col, 0.58 + fres * 0.3);
}`;

const BLOB_VS = `
attribute vec3 aPos;
attribute vec2 aUV;
uniform mat4 uProj, uView, uModel;
varying vec2 vUV;
void main() {
  vUV = aUV;
  gl_Position = uProj * uView * uModel * vec4(aPos, 1.0);
}`;

const BLOB_FS = `
precision mediump float;
varying vec2 vUV;
void main() {
  float d = distance(vUV, vec2(0.5, 0.5)) * 2.0;
  float a = (1.0 - smoothstep(0.25, 1.0, d)) * 0.16;
  gl_FragColor = vec4(0.06, 0.06, 0.09, a);
}`;

/* --------------------------------------------------------------- renderer */
const renderer = {
  gl: null, canvas: null,
  W: 0, H: 0, dpr: 1,
  lit: { prog: null, loc: {} },
  blob: { prog: null, loc: {} },
  water: { prog: null, loc: {} },
  textures: {},
  time: 0,
  // the world's palette of moods, set by whoever owns the room
  clearColor: [0.945, 0.94, 0.933],
  fog: [0.945, 0.94, 0.933],
  fogRange: [8, 30],
  tint: [1, 1, 1],
  fov: Math.PI / 3.1,
  near: 0.05,
  far: 80,

  init(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl', { antialias: true });
    if (!gl) return false;
    this.gl = gl;

    const compile = (src, type) => {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      return sh;
    };
    const link = (vs, fs, uniforms, attribs) => {
      const prog = gl.createProgram();
      gl.attachShader(prog, compile(vs, gl.VERTEX_SHADER));
      gl.attachShader(prog, compile(fs, gl.FRAGMENT_SHADER));
      gl.linkProgram(prog);
      const loc = {};
      uniforms.forEach((n) => { loc[n] = gl.getUniformLocation(prog, n); });
      attribs.forEach((n) => { loc[n] = gl.getAttribLocation(prog, n); });
      return { prog, loc };
    };

    this.lit = link(LIT_VS, LIT_FS,
      ['uProj', 'uView', 'uModel', 'uColor', 'uEye', 'uFog', 'uFogRange', 'uTint', 'uTex', 'uHasTex', 'uTile'],
      ['aPos', 'aNorm', 'aUV']);
    this.blob = link(BLOB_VS, BLOB_FS,
      ['uProj', 'uView', 'uModel'],
      ['aPos', 'aUV']);
    this.water = link(WATER_VS, WATER_FS,
      ['uProj', 'uView', 'uModel', 'uEye', 'uShallow', 'uDeep', 'uSky', 'uTime'],
      ['aPos', 'aUV']);

    // a white fallback so untextured meshes still sample something sane
    const wt = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, wt);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE,
      new Uint8Array([255, 255, 255, 255]));
    this.white = wt;

    this.resize();
    addEventListener('resize', () => this.resize());
    return true;
  },

  resize() {
    const gl = this.gl;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.W = window.innerWidth; this.H = window.innerHeight;
    this.canvas.width = Math.floor(this.W * this.dpr);
    this.canvas.height = Math.floor(this.H * this.dpr);
    this.canvas.style.width = this.W + 'px';
    this.canvas.style.height = this.H + 'px';
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
  },

  // geometry cpu -> gpu. returns the handle every node carries around
  upload(geo) {
    const gl = this.gl;
    const mk = (arr) => {
      const b = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, arr, gl.STATIC_DRAW);
      return b;
    };
    const ib = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, geo.idx, gl.STATIC_DRAW);
    return {
      pos: mk(geo.pos), norm: geo.norm ? mk(geo.norm) : null,
      uv: geo.uv ? mk(geo.uv) : null,
      idx: ib, count: geo.idx.length,
    };
  },

  // a texture from any canvas or image. tile is how many world units one
  // repeat covers. power-of-two sources only (webgl1 is old and strict).
  texture(name, src, tile) {
    const gl = this.gl;
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.generateMipmap(gl.TEXTURE_2D);
    this.textures[name] = { tex: t, tile: tile || 1 };
  },

  drawMesh(g, L) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, g.pos);
    gl.enableVertexAttribArray(L.aPos);
    gl.vertexAttribPointer(L.aPos, 3, gl.FLOAT, false, 0, 0);
    if (L.aNorm !== undefined && L.aNorm !== -1 && g.norm) {
      gl.bindBuffer(gl.ARRAY_BUFFER, g.norm);
      gl.enableVertexAttribArray(L.aNorm);
      gl.vertexAttribPointer(L.aNorm, 3, gl.FLOAT, false, 0, 0);
    }
    if (g.uv && L.aUV !== undefined && L.aUV !== -1) {
      gl.bindBuffer(gl.ARRAY_BUFFER, g.uv);
      gl.enableVertexAttribArray(L.aUV);
      gl.vertexAttribPointer(L.aUV, 2, gl.FLOAT, false, 0, 0);
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, g.idx);
    gl.drawElements(gl.TRIANGLES, g.count, gl.UNSIGNED_SHORT, 0);
  },

  // one call: the whole world, three passes. the camera is the player's head.
  render(scene, player) {
    const gl = this.gl;
    this.time = performance.now() / 1000;
    const shx = player.shake ? (Math.random() - 0.5) * player.shake * 0.06 : 0;
    const shy = player.shake ? (Math.random() - 0.5) * player.shake * 0.06 : 0;
    const proj = m4persp(this.fov, this.W / this.H, this.near, this.far);
    const view = m4mul(
      m4mul(m4rotX(-player.pitch), m4rotY(-player.yaw)),
      m4trans(-(player.x + shx), -(player.y + shy), -player.z)
    );

    gl.clearColor(this.clearColor[0] * this.tint[0], this.clearColor[1] * this.tint[1], this.clearColor[2] * this.tint[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);

    // pass 1: the lit world
    const L = this.lit;
    gl.useProgram(L.prog);
    gl.uniformMatrix4fv(L.loc.uProj, false, proj);
    gl.uniformMatrix4fv(L.loc.uView, false, view);
    gl.uniform3f(L.loc.uEye, player.x, player.y, player.z);
    gl.uniform3fv(L.loc.uFog, this.fog);
    gl.uniform2f(L.loc.uFogRange, this.fogRange[0], this.fogRange[1]);
    gl.uniform3fv(L.loc.uTint, this.tint);
    this.walk(scene.root, null, 'lit');

    // pass 2: the soft blobs that pretend to be shadows
    const B = this.blob;
    gl.useProgram(B.prog);
    gl.uniformMatrix4fv(B.loc.uProj, false, proj);
    gl.uniformMatrix4fv(B.loc.uView, false, view);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    this.walk(scene.root, null, 'blob');
    gl.depthMask(true);
    gl.disable(gl.BLEND);

    // pass 3: water — transparent and alive, nothing like plastic
    const W = this.water;
    gl.useProgram(W.prog);
    gl.uniformMatrix4fv(W.loc.uProj, false, proj);
    gl.uniformMatrix4fv(W.loc.uView, false, view);
    gl.uniform3f(W.loc.uEye, player.x, player.y, player.z);
    gl.uniform3f(W.loc.uShallow, 0.52, 0.76, 0.82);
    gl.uniform3f(W.loc.uDeep, 0.14, 0.38, 0.58);
    gl.uniform3f(W.loc.uSky, 0.85, 0.9, 0.94);
    gl.uniform1f(W.loc.uTime, this.time);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    this.walk(scene.root, null, 'water');
    gl.depthMask(true);
    gl.disable(gl.BLEND);

    // overlay pass: gizmos and handles live on top of the world — the
    // arrows must never hide inside the thing they are moving
    gl.useProgram(this.lit.prog);
    gl.disable(gl.DEPTH_TEST);
    this.walk(scene.root, null, 'overlay');
    gl.enable(gl.DEPTH_TEST);
  },

  // depth-first through the scene graph. every node's world matrix is its
  // parent's world matrix * its own — which is why the door handle rides the
  // door for free.
  walk(node, parentM, pass) {
    if (!node.visible) return;
    const gl = this.gl;
    const m = parentM ? m4mul(parentM, node.local()) : node.local();
    if (node.mesh) {
      const hidden = node.zone != null && scene.hidden[node.zone];
      const isWater = node.mat === 'water';
      const want = pass === 'overlay' ? !!node.overlay
        : pass === 'water' ? isWater
        : pass === 'blob' ? !!node.shadow
        : !node.shadow && !isWater && !node.overlay;
      if (!hidden && want) {
        if (pass === 'blob') {
          gl.uniformMatrix4fv(this.blob.loc.uModel, false, m);
          this.drawMesh(node.mesh, this.blob.loc);
        } else if (pass === 'water') {
          gl.uniformMatrix4fv(this.water.loc.uModel, false, m);
          this.drawMesh(node.mesh, this.water.loc);
        } else {
          const t = node.tex && this.textures[node.tex];
          gl.bindTexture(gl.TEXTURE_2D, t ? t.tex : this.white);
          gl.uniform1f(this.lit.loc.uHasTex, t ? 1 : 0);
          gl.uniform1f(this.lit.loc.uTile, t ? t.tile : 1);
          gl.uniformMatrix4fv(this.lit.loc.uModel, false, m);
          gl.uniform3fv(this.lit.loc.uColor, node.color);
          this.drawMesh(node.mesh, this.lit.loc);
        }
      }
    }
    for (const c of node.children) this.walk(c, m, pass);
  },
};

/* ------------------------------------------------------------- scene graph */
// a node is a thing with a place, maybe a mesh, maybe children. the door and
// its handle are one node with a child now — no more matrix surgery.
class Node {
  constructor(opts) {
    opts = opts || {};
    this.x = opts.x || 0; this.y = opts.y || 0; this.z = opts.z || 0;
    this.rx = opts.rx || 0; this.ry = opts.ry || 0; this.rz = opts.rz || 0;
    this.sx = opts.sx || 1; this.sy = opts.sy || 1; this.sz = opts.sz || 1;
    this.mesh = opts.mesh || null;
    this.color = opts.color || null;
    this.tex = opts.tex || null;       // a named texture from the renderer
    this.mat = opts.mat || null;       // 'water' for the living surface
    this.overlay = !!opts.overlay;     // drawn on top of the world (gizmos)
    this.shadow = !!opts.shadow;
    this.zone = (opts.zone != null) ? opts.zone : null;
    this.visible = opts.visible !== false;
    this.parent = null;
    this.children = [];
  }

  add(child) {
    child.parent = this;
    this.children.push(child);
    return child;
  }

  // this node in its parent's frame
  local() {
    let m = m4trans(this.x, this.y, this.z);
    if (this.ry) m = m4mul(m, m4rotY(this.ry));
    if (this.rx) m = m4mul(m, m4rotX(this.rx));
    if (this.rz) m = m4mul(m, m4rotZ(this.rz));
    if (this.sx !== 1 || this.sy !== 1 || this.sz !== 1) m = m4mul(m, m4scale(this.sx, this.sy, this.sz));
    return m;
  }
}

const scene = {
  root: new Node(),
  hidden: {},   // zone name -> hidden. a hidden zone vanishes entirely.

  hide(zone) { this.hidden[zone] = true; },
  show(zone) { this.hidden[zone] = false; },

  // place a box in the world. the workhorse of every room ever built.
  // r is the edge bevel — every box has one now, nothing looks like a cube.
  box(w, h, d, x, y, z, color, zone, tex, r) {
    const n = new Node({
      x, y, z, color, zone, tex,
      mesh: renderer.upload(bevelBoxGeo(w, h, d, r, [x, y, z])),
    });
    this.root.add(n);
    return n;
  },

  // a tapered box: wide at the top, narrow at the foot. for legs.
  frustum(wTop, dTop, wBot, dBot, h, x, y, z, color, zone, tex) {
    const n = new Node({
      x, y, z, color, zone, tex,
      mesh: renderer.upload(frustumBoxGeo(wTop, dTop, wBot, dBot, h, [x, y, z])),
    });
    this.root.add(n);
    return n;
  },

  // a smooth ball. knobs, and whatever else deserves to be round.
  sphere(r, x, y, z, color, zone, tex) {
    const n = new Node({
      x, y, z, color, zone, tex,
      mesh: renderer.upload(sphereGeo(r)),
    });
    this.root.add(n);
    return n;
  },

  // a soft shadow pooled under something. drawn in the blob pass.
  blob(w, d, x, z, zone) {
    const n = new Node({
      x, y: 0.012, z, zone, shadow: true,
      mesh: renderer.upload(quadGeo(w, d)),
    });
    this.root.add(n);
    return n;
  },

  // take a node (and its children) out of the world
  remove(node) {
    const p = node.parent;
    if (p) {
      const i = p.children.indexOf(node);
      if (i !== -1) p.children.splice(i, 1);
      node.parent = null;
    }
    if (node.mesh) {
      const gl = renderer.gl;
      gl.deleteBuffer(node.mesh.pos);
      if (node.mesh.norm) gl.deleteBuffer(node.mesh.norm);
      if (node.mesh.uv) gl.deleteBuffer(node.mesh.uv);
      gl.deleteBuffer(node.mesh.idx);
    }
    for (const c of node.children.slice()) this.remove(c);
  },
};

/* ------------------------------------------------------------------- input */
// keys are held state. pressed() is a one-shot edge — it fires once per
// physical press and consumes itself. holding a key does not re-fire, which
// is how mute stopped strobing.
const input = {
  keys: {},
  _pressed: {},
  dx: 0, dy: 0,          // mouse deltas since the last endFrame
  sens: 0.0022,

  attach(canvas) {
    addEventListener('keydown', (e) => {
      const k = e.key.toLowerCase();
      if (!e.repeat) this._pressed[k] = true;
      this.keys[k] = true;
      if ([' ', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) e.preventDefault();
      // crouching is ctrl, and ctrl chords are how browsers eat games.
      // refuse every one of them we are allowed to touch.
      if (e.ctrlKey && ['w', 'a', 's', 'd', ' ', 'c', 'e', 'm', 'f', 'p'].includes(k)) e.preventDefault();
    });
    addEventListener('keyup', (e) => { this.keys[e.key.toLowerCase()] = false; });
    addEventListener('blur', () => { for (const k in this.keys) this.keys[k] = false; });
    addEventListener('mousemove', (e) => {
      if (document.pointerLockElement !== canvas) return;
      this.dx += e.movementX;
      this.dy += e.movementY;
    });
    canvas.addEventListener('click', () => {
      canvas.requestPointerLock && canvas.requestPointerLock();
    });
  },

  axes() {
    return {
      fwd: (this.keys.w || this.keys.arrowup ? 1 : 0) - (this.keys.s || this.keys.arrowdown ? 1 : 0),
      strafe: (this.keys.d || this.keys.arrowright ? 1 : 0) - (this.keys.a || this.keys.arrowleft ? 1 : 0),
    };
  },

  // true exactly once per press, then forgotten
  pressed(key) {
    if (!this._pressed[key]) return false;
    delete this._pressed[key];
    return true;
  },

  endFrame() { this.dx = 0; this.dy = 0; },
};

/* ----------------------------------------------------------------- physics */
// axis-aligned boxes and a first-person body. no spheres, no broadphase, no
// problem: this world is made of rectangles and always will be.
const physics = {
  solids: [],

  // add a solid slab of world. h is its top — it doubles as a standable
  // surface (furniture) when h is low. y1 is its underside: crawl under
  // things that have one. the axes get sorted: nobody should ever have to
  // think about which of two numbers came first.
  add(x1, x2, z1, z2, h, y1) {
    const s = {
      x1: Math.min(x1, x2), x2: Math.max(x1, x2),
      z1: Math.min(z1, z2), z2: Math.max(z1, z2),
      h, y1: y1 || 0, on: true,
    };
    this.solids.push(s);
    return s;
  },

  // water: a rectangle with a surface height. bodies inside it swim.
  waters: [],
  water(x1, x2, z1, z2, y) {
    const w = { x1, x2, z1, z2, y };
    this.waters.push(w);
    return w;
  },
  waterAt(x, z) {
    for (const w of this.waters) {
      if (x > w.x1 && x < w.x2 && z > w.z1 && z < w.z2) return w;
    }
    return null;
  },

  // the ground is not always at zero — some rooms have a deep end.
  floorAt: (x, z) => 0,
};

const player = {
  x: 0, y: 1.65, z: 3.1,
  yaw: 0, pitch: -0.06,
  vx: 0, vz: 0,
  vy: 0, jumpY: 0, grounded: true,
  bob: 0, shake: 0,
  speed: 3.4,
  lim: 0.32,          // body radius
  eyeHeight: 1.65,    // where the head currently is — it dips when crouched
  standH: 1.65,
  crouchH: 0.98,
  crouchLatch: false, // tapped into place — crouched until tapped again
  // sound hooks. the engine notices the events; the world decides the sounds.
  onStep: null, onJump: null, onLand: null,
  stepAcc: 0,

  look(dx, dy) {
    this.yaw -= dx * input.sens;
    this.pitch -= dy * input.sens;
    this.pitch = Math.max(-1.5, Math.min(1.5, this.pitch));
  },

  // walk the body through the world. bounds(nx, nz) is the building's own
  // outer clamp — every room knows its shape better than the engine does.
  move(dt, bounds) {
    const { fwd, strafe } = input.axes();
    const sinY = Math.sin(this.yaw), cosY = Math.cos(this.yaw);
    // ctrl taps latch the crouch (the game owns the latch), holding c still
    // ducks. nobody should ever hold ctrl while walking — ctrl+w eats tabs.
    const crouching = this.crouchLatch || !!input.keys.c || !!input.keys.control;
    const wantX = (-sinY * fwd + cosY * strafe) * this.speed;
    const wantZ = (-cosY * fwd - sinY * strafe) * this.speed;

    // the medium decides the mood: air is quick, water is slow and heavy
    const water = physics.waterAt(this.x, this.z);
    this.inWater = !!water && this.y < water.y + 0.5;
    this.submerged = this.inWater && this.y < water.y;

    const lerp = Math.min(1, dt * (this.inWater ? 4 : 11));
    const spd = (this.inWater ? 0.55 : 1) * (crouching ? 0.5 : 1);
    this.vx += (wantX * spd - this.vx) * lerp;
    this.vz += (wantZ * spd - this.vz) * lerp;

    let nx = this.x + this.vx * dt;
    let nz = this.z + this.vz * dt;
    if (bounds) { const r = bounds(nx, nz); nx = r[0]; nz = r[1]; }
    const prevX = this.x, prevZ = this.z;

    const lim = this.lim;
    for (const b of physics.solids) {
      if (!b.on) continue;
      // furniture only blocks you while your feet are below its top — above
      // it, you are standing on it
      if (this.jumpY >= b.h - 0.12) continue;
      // and nothing blocks a body that fits underneath it. this is what
      // crouching is for.
      if (this.jumpY + this.eyeHeight + 0.22 < b.y1 + 0.02) continue;
      if (nx > b.x1 - lim && nx < b.x2 + lim && nz > b.z1 - lim && nz < b.z2 + lim) {
        const dl = Math.abs(nx - (b.x1 - lim));
        const dr = Math.abs((b.x2 + lim) - nx);
        const du = Math.abs(nz - (b.z1 - lim));
        const dd = Math.abs((b.z2 + lim) - nz);
        const min = Math.min(dl, dr, du, dd);
        if (min === dl) nx = b.x1 - lim;
        else if (min === dr) nx = b.x2 + lim;
        else if (min === du) nz = b.z1 - lim;
        else nz = b.z2 + lim;
      }
    }
    this.x = nx;
    this.z = nz;

    if (this.inWater) {
      const floatBand = water.y + 0.1 - this.eyeHeight;   // eyes 10cm clear
      const surface = water.y + 0.32 - this.eyeHeight;
      const pressing = input.keys[' '] || input.keys.shift;
      if (!pressing && !this.grounded && this.jumpY > floatBand - 0.5) {
        // nothing pressed near the surface: float on it. the head stays out
        // and the world stays normal — no overlay, no muffle, no drama.
        this.vy *= 1 - Math.min(1, dt * 8);
        this.jumpY += this.vy * dt;
        if (this.jumpY < floatBand) this.jumpY = floatBand;
        if (this.jumpY > surface) this.jumpY = surface;
      } else {
        // swimming: space rises, shift sinks
        let ay = -2.2;
        if (input.keys[' ']) ay = 13;
        else if (input.keys.shift) ay = -10;
        this.vy = Math.max(-2.4, Math.min(2.6, this.vy * (1 - Math.min(1, dt * 2.6)) + ay * dt));
        this.jumpY += this.vy * dt;
        if (this.jumpY > surface) {
          this.jumpY = surface;
          if (this.vy > 0) this.vy = 0;
        }
      }
    } else {
      // jumping: because even a room this empty deserves airtime.
      // crouching is the opposite of airtime.
      if (input.keys[' '] && this.grounded && !crouching) {
        this.vy = 7.2; this.grounded = false;
        if (this.onJump) this.onJump();
      }
      this.vy = Math.max(-40, this.vy - 22 * dt);
      this.jumpY += this.vy * dt;
    }

    // the ground under your feet: the floor, or a table you landed on
    let groundY = physics.floorAt(this.x, this.z);
    for (const b of physics.solids) {
      if (!b.on) continue;
      // a slab you are standing under is a ceiling, not a floor
      if (this.jumpY < b.y1 - 0.05) continue;
      const cx = (b.x1 + b.x2) / 2, cz = (b.z1 + b.z2) / 2;
      if (Math.abs(this.x - cx) < (b.x2 - b.x1) / 2 && Math.abs(this.z - cz) < (b.z2 - b.z1) / 2) {
        groundY = Math.max(groundY, b.h);
      }
    }
    if (this.jumpY <= groundY && this.vy <= 0) {
      if (!this.grounded && !this.inWater && this.onLand) this.onLand(Math.abs(this.vy));
      this.jumpY = groundY;
      this.vy = 0;
      this.grounded = true;
    } else if (this.jumpY > groundY + 0.01) {
      this.grounded = false;
    }

    const moving = Math.hypot(this.vx, this.vz);
    // footsteps: one every couple of meters, counted by ground actually
    // covered — shoving a wall is silent, and so is the pool floor
    if (this.grounded && !this.inWater && moving > 0.5) {
      this.stepAcc += Math.hypot(this.x - prevX, this.z - prevZ);
      if (this.stepAcc > 2.05) {
        this.stepAcc = 0;
        if (this.onStep) this.onStep();
      }
    }
    this.bob += dt * (4 + moving * 1.6);
    const bobY = Math.sin(this.bob * 2) * 0.017 * Math.min(1, moving / this.speed) * (this.grounded ? 1 : 0) * (crouching ? 0.45 : 1);
    // the world sees a shorter you while crouched — and so does the water
    this.eyeHeight = damp(this.eyeHeight, crouching ? this.crouchH : this.standH, dt * 9);
    this.y = this.eyeHeight + this.jumpY + bobY;
  },
};

/* ------------------------------------------------------------------- audio */
// two channels: music (a looping file) and hiss (procedural white noise).
// one mute switch for both. the browser keeps everything silent until a
// gesture, which is what gesture() is for.
const audio = {
  ctx: null,
  musicEl: null,
  musicUrl: null,
  musicVol: 0.32,
  waterEl: null,
  waterUrl: null,
  waterVol: 0,
  hissGain: null,
  hissVol: 0,
  sfxGain: null,
  sfxLevel: 2.5,    // the sfx bus runs hot — synth gains stay musical, not tiny
  windGain: null,
  noiseBuf: null,
  master: null,
  muffle: null,
  muted: false,

  // white noise through a highpass. gain starts at 0 — it earns its volume.
  initHiss(hz) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ac = new AC();
    const len = Math.floor(ac.sampleRate * 2);
    const buf = ac.createBuffer(1, len, ac.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const src = ac.createBufferSource();
    src.buffer = buf; src.loop = true;
    const hp = ac.createBiquadFilter();
    hp.type = 'highpass'; hp.frequency.value = hz || 700;
    const g = ac.createGain();
    g.gain.value = 0;
    src.connect(hp); hp.connect(g); g.connect(ac.destination);
    src.start();
    this.ctx = ac;
    this.hissGain = g;
    this.noiseBuf = buf;
    this.initSfx();
  },

  // the sfx bus + a wind layer that answers to falling bodies. everything
  // meets in one master, because some day the world will be under water.
  initSfx() {
    const ac = this.ctx;
    if (!ac) return;
    this.master = ac.createGain();
    this.muffle = ac.createBiquadFilter();
    this.muffle.type = 'lowpass';
    this.muffle.frequency.value = 20000;
    this.master.connect(this.muffle);
    this.muffle.connect(ac.destination);
    if (this.hissGain) {
      this.hissGain.disconnect();
      this.hissGain.connect(this.master);
    }
    this.sfxGain = ac.createGain();
    this.sfxGain.gain.value = this.muted ? 0 : this.sfxLevel;
    this.sfxGain.connect(this.master);
    const src = ac.createBufferSource();
    src.buffer = this.noiseBuf; src.loop = true;
    const bp = ac.createBiquadFilter();
    bp.type = 'bandpass'; bp.frequency.value = 1100; bp.Q.value = 0.6;
    const g = ac.createGain();
    g.gain.value = 0;
    src.connect(bp); bp.connect(g); g.connect(this.sfxGain);
    src.start();
    this.windGain = g;
    this.apply();
  },

  // everything under water sounds like everything under water
  setMuffle(hz) {
    if (this.muffle && this.ctx) {
      this.muffle.frequency.setTargetAtTime(Math.max(160, hz), this.ctx.currentTime, 0.22);
    }
  },

  // the air around a moving body. 0 = standing still, which is most of life.
  setWind(v) {
    if (this.windGain && this.ctx) {
      this.windGain.gain.setTargetAtTime(v, this.ctx.currentTime, 0.1);
    }
  },

  // recorded foley. real sounds for a real room.
  samples: {},

  loadSample(name, url) {
    const ac = this.ctx;
    if (!ac) return;
    fetch(url)
      .then((r) => r.arrayBuffer())
      .then((b) => ac.decodeAudioData(b))
      .then((buf) => { this.samples[name] = buf; })
      .catch(() => { /* the synth carries on without it */ });
  },

  // play a sample — pass an array to pick one at random. every play gets its
  // own pitch and loudness, so the room never sounds looped.
  playSample(name, o) {
    o = o || {};
    const ac = this.ctx;
    const names = Array.isArray(name) ? name : [name];
    const avail = names.filter((n) => this.samples[n]);
    if (!ac || !avail.length || !this.sfxGain) return false;
    const buf = this.samples[avail[(Math.random() * avail.length) | 0]];
    const src = ac.createBufferSource();
    src.buffer = buf;
    const variance = o.variance == null ? 0.1 : o.variance;
    src.playbackRate.value = (o.rate || 1) * (1 + (Math.random() - 0.5) * 2 * variance);
    const g = ac.createGain();
    g.gain.value = (o.gain == null ? 0.4 : o.gain) * (0.88 + Math.random() * 0.24);
    src.connect(g); g.connect(this.sfxGain);
    src.start(ac.currentTime + (o.delay || 0));
    return true;
  },

  // the synth. two primitives make every sound this world will ever need.
  // envelopes have body: quick attack, a held sag, then the release. without
  // the middle stage every sound is just a 30ms ghost.
  sfx: {
    // a filtered noise burst — footsteps, whooshes, creak texture, rumble
    noise(o) {
      o = o || {};
      const ac = audio.ctx;
      if (!ac || !audio.sfxGain) return;
      const dur = o.dur || 0.15, gain = o.gain || 0.1;
      const t = ac.currentTime + (o.delay || 0);
      const src = ac.createBufferSource();
      src.buffer = audio.noiseBuf;
      src.loop = true;
      // never the same footstep twice
      src.playbackRate.value = 0.85 + Math.random() * 0.3;
      const f = ac.createBiquadFilter();
      f.type = o.type || 'lowpass';
      f.frequency.setValueAtTime(o.freq || 800, t);
      f.Q.value = o.q == null ? 1 : o.q;
      if (o.endFreq) f.frequency.exponentialRampToValueAtTime(Math.max(20, o.endFreq), t + dur);
      const g = ac.createGain();
      const atk = Math.min(o.attack == null ? 0.012 : o.attack, dur * 0.5);
      const body = Math.max(atk + 0.02, dur * 0.3);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(gain, t + atk);
      g.gain.exponentialRampToValueAtTime(gain * 0.55, t + body);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      src.connect(f); f.connect(g); g.connect(audio.sfxGain);
      src.start(t, Math.random() * 1.5);
      src.stop(t + dur + 0.03);
    },

    // a pitched body — thumps, sighs, the wooden part of things
    tone(o) {
      o = o || {};
      const ac = audio.ctx;
      if (!ac || !audio.sfxGain) return;
      const dur = o.dur || 0.2, gain = o.gain || 0.1;
      const t = ac.currentTime + (o.delay || 0);
      const osc = ac.createOscillator();
      osc.type = o.type || 'sine';
      osc.frequency.setValueAtTime(o.freq || 200, t);
      if (o.endFreq) osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.endFreq), t + dur);
      const g = ac.createGain();
      const atk = Math.min(o.attack == null ? 0.008 : o.attack, dur * 0.5);
      const body = Math.max(atk + 0.02, dur * 0.3);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(gain, t + atk);
      g.gain.exponentialRampToValueAtTime(gain * 0.55, t + body);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(g); g.connect(audio.sfxGain);
      osc.start(t);
      osc.stop(t + dur + 0.03);
    },
  },

  playMusic(url, vol) {
    this.musicUrl = url;
    this.musicVol = vol;
    const el = new Audio(url);
    el.loop = true;
    el.volume = vol;
    this.musicEl = el;
    this.route(el);
    el.play().catch(() => {});   // gesture() retries if the browser says no
    this.apply();
  },

  // the pool room has its own tide
  playWater(url, vol) {
    this.waterUrl = url;
    this.waterVol = vol;
    const el = new Audio(url);
    el.loop = true;
    el.volume = vol;
    this.waterEl = el;
    this.route(el);
    el.play().catch(() => {});
    this.apply();
  },

  // an element that speaks through the web graph gets the master's muffle
  route(el) {
    const ac = this.ctx;
    if (!ac || !this.master) return;
    try {
      ac.createMediaElementSource(el).connect(this.master);
    } catch (e) { /* already routed */ }
  },

  gesture() {
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    if (this.musicUrl && (!this.musicEl || this.musicEl.paused)) {
      this.playMusic(this.musicUrl, this.musicVol);
    }
    if (this.waterUrl && (!this.waterEl || this.waterEl.paused)) {
      this.playWater(this.waterUrl, this.waterVol);
    }
    this.apply();
  },

  setLevels(musicVol, hissVol) {
    this.musicVol = musicVol;
    this.hissVol = hissVol;
    this.apply();
  },

  setWaterVol(v) {
    this.waterVol = v;
    this.apply();
  },

  setMuted(v) {
    this.muted = v;
    this.apply();
  },

  apply() {
    if (this.musicEl) {
      this.musicEl.muted = this.muted;
      this.musicEl.volume = this.musicVol;
    }
    if (this.waterEl) {
      this.waterEl.muted = this.muted;
      this.waterEl.volume = this.waterVol;
    }
    if (this.hissGain) {
      this.hissGain.gain.value = this.muted ? 0 : this.hissVol;
    }
    if (this.sfxGain) {
      this.sfxGain.gain.value = this.muted ? 0 : this.sfxLevel;
    }
  },
};

/* ------------------------------------------------------- state machine, loop */
// tiny on purpose. a state is a function (dt, t) -> next state name or null.
// t is how long you have been in this state. go() resets it.
function fsm(initial, states) {
  return {
    state: initial,
    t: 0,
    get active() { return !!states[this.state]; },
    go(s) { this.state = s; this.t = 0; },
    update(dt) {
      const fn = states[this.state];
      if (!fn) return;
      this.t += dt;
      const next = fn(dt, this.t);
      if (next) this.go(next);
    },
  };
}

const loop = {
  start(update, render) {
    let last = performance.now();
    const frame = (now) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      update(dt);
      render();
      input.endFrame();
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  },
};

/* ------------------------------------------------------------ the textures */
// painted at boot onto canvases: plaster, tile, acoustic ceiling, wood that
// remembers being a tree, pool tile. they modulate around white so the
// palette of whoever uses them stays in charge.

function makeTextures() {
  const cv = (s) => {
    const c = document.createElement('canvas');
    c.width = c.height = s;
    return c;
  };
  const grain = (c, amount, base) => {
    const x = c.getContext('2d');
    const img = x.getImageData(0, 0, c.width, c.height);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const n = (Math.random() - 0.5) * amount;
      d[i] = base + n; d[i + 1] = base + n * 0.98; d[i + 2] = base + n * 0.94; d[i + 3] = 255;
    }
    x.putImageData(img, 0, 0);
    return x;
  };
  const blotches = (x, size, count, alpha) => {
    // soft large-scale mottling so nothing is perfectly even
    for (let i = 0; i < count; i++) {
      const gx = Math.random() * size, gy = Math.random() * size;
      const r = size * (0.12 + Math.random() * 0.3);
      const g = x.createRadialGradient(gx, gy, 0, gx, gy, r);
      const v = Math.random() > 0.5 ? 255 : 150;
      g.addColorStop(0, 'rgba(' + v + ',' + v + ',' + v + ',' + alpha + ')');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      x.fillStyle = g;
      x.fillRect(0, 0, size, size);
    }
  };

  // plaster walls: fine tooth and the faint hand of the painter
  const wall = cv(512);
  blotches(grain(wall, 12, 236), 512, 14, 0.05);
  renderer.texture('wall', wall, 1.6);

  // the floor: one big tile per meter, grout at the seams
  const floor = cv(512);
  const fx = grain(floor, 9, 228);
  blotches(fx, 512, 8, 0.04);
  fx.strokeStyle = 'rgba(120, 118, 112, 0.3)';
  fx.lineWidth = 3;
  fx.strokeRect(1.5, 1.5, 509, 509);
  fx.strokeStyle = 'rgba(255, 255, 255, 0.3)';
  fx.lineWidth = 1;
  fx.strokeRect(4.5, 4.5, 503, 503);
  renderer.texture('floor', floor, 1);

  // ceiling: fine acoustic tooth, slightly shy
  const ceiling = cv(256);
  grain(ceiling, 15, 240);
  renderer.texture('ceiling', ceiling, 1.2);

  // wood: fine straight grain with the occasional darker streak. the old
  // recipe swam like a zebra — this one has a job.
  const wood = cv(256);
  const wc = wood.getContext('2d');
  const wimg = wc.createImageData(256, 256);
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 256; x++) {
      const wob = Math.sin(x * 0.013) * 3.5 + Math.sin(x * 0.041 + 1.1) * 1.8;
      const rings = Math.sin((y + wob) * 0.55) * 4 + Math.sin((y + wob) * 0.13) * 6;
      const fibers = Math.sin(y * 1.9 + Math.sin(x * 0.02) * 1.5) * 1.6;
      const v = 228 + rings + fibers + (Math.random() - 0.5) * 5;
      const i = (y * 256 + x) * 4;
      wimg.data[i] = v; wimg.data[i + 1] = v * 0.965; wimg.data[i + 2] = v * 0.915; wimg.data[i + 3] = 255;
    }
  }
  wc.putImageData(wimg, 0, 0);
  // a few darker streaks where the tree had a bad year
  wc.strokeStyle = 'rgba(90, 62, 40, 0.14)';
  for (let s = 0; s < 7; s++) {
    const yy = Math.random() * 256;
    wc.lineWidth = 1 + Math.random() * 1.5;
    wc.beginPath();
    for (let xx = 0; xx <= 256; xx += 16) {
      const wob2 = Math.sin(xx * 0.013) * 3.5 + Math.sin(xx * 0.041 + 1.1) * 1.8;
      if (xx === 0) wc.moveTo(xx, yy + wob2); else wc.lineTo(xx, yy + wob2);
    }
    wc.stroke();
  }
  renderer.texture('wood', wood, 0.7);

  // darker wood for legs and rails — the same tree, less light
  const woodDark = cv(256);
  const wdc = woodDark.getContext('2d');
  wdc.drawImage(wood, 0, 0);
  wdc.fillStyle = 'rgba(70, 60, 55, 0.18)';
  wdc.fillRect(0, 0, 256, 256);
  renderer.texture('woodDark', woodDark, 0.35);

  // pool tile: small pale squares with grout, each one a slightly different day
  const pool = cv(256);
  const px = grain(pool, 7, 235);
  for (let ty = 0; ty < 4; ty++) {
    for (let tx = 0; tx < 4; tx++) {
      const v = Math.random() > 0.5 ? 255 : 195;
      px.fillStyle = 'rgba(' + v + ',' + v + ',' + v + ',0.05)';
      px.fillRect(tx * 64 + 2, ty * 64 + 2, 60, 60);
    }
  }
  px.strokeStyle = 'rgba(255, 255, 255, 0.55)';
  px.lineWidth = 3;
  for (let i = 0; i <= 256; i += 64) {
    px.beginPath(); px.moveTo(i, 0); px.lineTo(i, 256); px.stroke();
    px.beginPath(); px.moveTo(0, i); px.lineTo(256, i); px.stroke();
  }
  renderer.texture('pool', pool, 0.6);
}

global.Eng = {
  math: { m4id, m4mul, m4trans, m4rotX, m4rotY, m4rotZ, m4scale, m4persp, hsv },
  geo: { boxGeo, quadGeo, bevelBoxGeo, frustumBoxGeo, sphereGeo },
  tween: { damp, easeOutCubic },
  makeTextures,
  Node,
  scene,
  renderer,
  input,
  physics,
  player,
  audio,
  fsm,
  loop,
};
})(window);
