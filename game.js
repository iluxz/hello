// hello — a white room, a table, a chair.
// raw webgl, no libraries. first person: wasd + mouse (pointer lock).

/* ------------------------------------------------------------------- mat4 */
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

function m4persp(fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ]);
}

/* --------------------------------------------------------------- geometry */
// axis-aligned box centered at origin
function boxGeo(w, h, d) {
  const x = w / 2, y = h / 2, z = d / 2;
  const p = [], n = [], idx = [];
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
    for (let i = 0; i < 4; i++) { p.push(f[i][0], f[i][1], f[i][2]); n.push(f[4][0], f[4][1], f[4][2]); }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  });
  return { pos: new Float32Array(p), norm: new Float32Array(n), idx: new Uint16Array(idx) };
}

// flat quad on the xz plane (for soft shadows), with uv for the radial fade
function quadGeo(w, d) {
  const x = w / 2, z = d / 2;
  return {
    pos: new Float32Array([-x, 0, -z, x, 0, -z, x, 0, z, -x, 0, z]),
    norm: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
    uv: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
    idx: new Uint16Array([0, 1, 2, 0, 2, 3]),
  };
}

/* ----------------------------------------------------------------- shader */
const VS = `
attribute vec3 aPos;
attribute vec3 aNorm;
uniform mat4 uProj, uView, uModel;
varying vec3 vN, vP;
void main() {
  vec4 wp = uModel * vec4(aPos, 1.0);
  vP = wp.xyz;
  vN = mat3(uModel[0].xyz, uModel[1].xyz, uModel[2].xyz) * aNorm;
  gl_Position = uProj * uView * wp;
}`;

const FS = `
precision mediump float;
varying vec3 vN, vP;
uniform vec3 uColor, uEye, uFog;
void main() {
  vec3 N = normalize(vN);
  vec3 L = normalize(vec3(0.35, 0.9, 0.3));
  float lambert = max(dot(N, L), 0.0);
  float sky = 0.5 + 0.5 * N.y;
  vec3 col = uColor * (0.64 + lambert * 0.4) * (0.86 + sky * 0.14);
  float dist = distance(uEye, vP);
  float fog = smoothstep(8.0, 26.0, dist);
  gl_FragColor = vec4(mix(col, uFog, fog), 1.0);
}`;

// soft blob shadow: a quad that fades out from its center
const SVS = `
attribute vec3 aPos;
attribute vec2 aUV;
uniform mat4 uProj, uView, uModel;
varying vec2 vUV;
void main() {
  vUV = aUV;
  gl_Position = uProj * uView * uModel * vec4(aPos, 1.0);
}`;

const SFS = `
precision mediump float;
varying vec2 vUV;
void main() {
  float d = distance(vUV, vec2(0.5, 0.5)) * 2.0;
  float a = (1.0 - smoothstep(0.25, 1.0, d)) * 0.16;
  gl_FragColor = vec4(0.06, 0.06, 0.09, a);
}`;

/* ------------------------------------------------------------------- state */
let canvas, gl, prog, sprog, loc = {}, sloc = {};
let meshes = [];        // { geo, model, color, shadow }
let W = 0, H = 0, dpr = 1;

const eye = { x: 0, y: 1.65, z: 3.1 };
let yaw = 0, pitch = -0.06;
let vx = 0, vz = 0;
let bob = 0;
const keys = {};

const ROOM = { w: 9, h: 3.2, d: 9 };   // x, y, z
const BLOCKERS = [
  { x1: -0.95, x2: 0.95, z1: -1.05, z2: 0.25 },  // table
  { x1: -0.32, x2: 0.32, z1: 0.85, z2: 1.5 },    // chair
];

/* ------------------------------------------------------------------- boot */
function compile(src, type) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  return sh;
}

function upload(geo) {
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
    pos: mk(geo.pos), norm: mk(geo.norm),
    uv: geo.uv ? mk(geo.uv) : null,
    idx: ib, count: geo.idx.length,
  };
}

function addBox(w, h, d, x, y, z, color) {
  meshes.push({ geo: upload(boxGeo(w, h, d)), model: m4trans(x, y, z), color });
}
function addBlob(w, d, x, z) {
  meshes.push({ geo: upload(quadGeo(w, d)), model: m4trans(x, 0.012, z), shadow: true });
}

function buildScene() {
  const wall = [0.95, 0.945, 0.93];
  const floorC = [0.895, 0.885, 0.865];
  const ceil = [0.985, 0.98, 0.975];
  const wood = [0.5, 0.33, 0.19];
  const woodDark = [0.42, 0.27, 0.15];

  // the room
  addBox(ROOM.w, 0.1, ROOM.d, 0, -0.05, 0, floorC);            // floor
  addBox(ROOM.w, 0.1, ROOM.d, 0, ROOM.h + 0.05, 0, ceil);      // ceiling
  addBox(ROOM.w, ROOM.h, 0.1, 0, ROOM.h / 2, -ROOM.d / 2, wall); // back
  addBox(ROOM.w, ROOM.h, 0.1, 0, ROOM.h / 2, ROOM.d / 2, wall);  // front
  addBox(0.1, ROOM.h, ROOM.d, -ROOM.w / 2, ROOM.h / 2, 0, wall); // left
  addBox(0.1, ROOM.h, ROOM.d, ROOM.w / 2, ROOM.h / 2, 0, wall);  // right

  // the table
  const tx = 0, tz = -0.4;
  addBox(1.9, 0.09, 1.05, tx, 0.78, tz, wood);
  const leg = (ox, oz) => addBox(0.1, 0.78, 0.1, tx + ox, 0.39, tz + oz, woodDark);
  leg(-0.85, -0.42); leg(0.85, -0.42); leg(-0.85, 0.42); leg(0.85, 0.42);

  // the chair (facing the table)
  const cx = 0, cz = 1.18;
  addBox(0.52, 0.07, 0.52, cx, 0.46, cz, wood);
  addBox(0.52, 0.62, 0.07, cx, 0.78, cz + 0.23, wood);   // backrest
  const cleg = (ox, oz) => addBox(0.06, 0.46, 0.06, cx + ox, 0.23, cz + oz, woodDark);
  cleg(-0.2, -0.2); cleg(0.2, -0.2); cleg(-0.2, 0.2); cleg(0.2, 0.2);

  // the shadows that make them sit
  addBlob(2.6, 1.7, tx, tz);
  addBlob(1.05, 1.05, cx, cz);
}

function resize() {
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  W = window.innerWidth; H = window.innerHeight;
  canvas.width = Math.floor(W * dpr); canvas.height = Math.floor(H * dpr);
  canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
  gl.viewport(0, 0, canvas.width, canvas.height);
}

/* ------------------------------------------------------------------ input */
addEventListener('keydown', (e) => {
  keys[e.key.toLowerCase()] = true;
  if ([' ', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(e.key.toLowerCase())) e.preventDefault();
});
addEventListener('keyup', (e) => { keys[e.key.toLowerCase()] = false; });
addEventListener('blur', () => { for (const k in keys) keys[k] = false; });

canvas = document.getElementById('gl');
canvas.addEventListener('click', () => {
  canvas.requestPointerLock && canvas.requestPointerLock();
  document.getElementById('hint').classList.add('gone');
});
addEventListener('mousemove', (e) => {
  if (document.pointerLockElement !== canvas) return;
  yaw -= e.movementX * 0.0022;
  pitch -= e.movementY * 0.0022;
  pitch = Math.max(-1.5, Math.min(1.5, pitch));
});

/* ------------------------------------------------------------------ think */
function move(dt) {
  const fwd = (keys.w || keys.arrowup ? 1 : 0) - (keys.s || keys.arrowdown ? 1 : 0);
  const strafe = (keys.d || keys.arrowright ? 1 : 0) - (keys.a || keys.arrowleft ? 1 : 0);
  const speed = 3.4;
  const sinY = Math.sin(yaw), cosY = Math.cos(yaw);
  const wantX = (-sinY * fwd + cosY * strafe) * speed;
  const wantZ = (-cosY * fwd - sinY * strafe) * speed;
  const lerp = Math.min(1, dt * 11);
  vx += (wantX - vx) * lerp;
  vz += (wantZ - vz) * lerp;

  let nx = eye.x + vx * dt;
  let nz = eye.z + vz * dt;

  // room bounds
  const lim = 0.32;
  nx = Math.max(-ROOM.w / 2 + lim, Math.min(ROOM.w / 2 - lim, nx));
  nz = Math.max(-ROOM.d / 2 + lim, Math.min(ROOM.d / 2 - lim, nz));

  // furniture: slide along the edges
  for (const b of BLOCKERS) {
    if (nx > b.x1 - lim && nx < b.x2 + lim && nz > b.z1 - lim && nz < b.z2 + lim) {
      const pushLeft = Math.abs(nx - (b.x1 - lim));
      const pushRight = Math.abs((b.x2 + lim) - nx);
      const pushUp = Math.abs(nz - (b.z1 - lim));
      const pushDown = Math.abs((b.z2 + lim) - nz);
      const min = Math.min(pushLeft, pushRight, pushUp, pushDown);
      if (min === pushLeft) nx = b.x1 - lim;
      else if (min === pushRight) nx = b.x2 + lim;
      else if (min === pushUp) nz = b.z1 - lim;
      else nz = b.z2 + lim;
    }
  }
  eye.x = nx;
  eye.z = nz;

  // head bob sells the walking
  const moving = Math.hypot(vx, vz);
  bob += dt * (4 + moving * 1.6);
  eye.y = 1.65 + Math.sin(bob * 2) * 0.017 * Math.min(1, moving / speed);
}

function render() {
  const proj = m4persp(Math.PI / 3.1, W / H, 0.05, 60);
  const view = m4mul(m4mul(m4rotX(-pitch), m4rotY(-yaw)), m4trans(-eye.x, -eye.y, -eye.z));

  gl.clearColor(0.945, 0.94, 0.933, 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.enable(gl.DEPTH_TEST);

  // solids
  gl.useProgram(prog);
  gl.uniformMatrix4fv(loc.uProj, false, proj);
  gl.uniformMatrix4fv(loc.uView, false, view);
  gl.uniform3f(loc.uEye, eye.x, eye.y, eye.z);
  gl.uniform3f(loc.uFog, 0.945, 0.94, 0.933);
  for (const m of meshes) {
    if (m.shadow) continue;
    gl.uniformMatrix4fv(loc.uModel, false, m.model);
    gl.uniform3fv(loc.uColor, m.color);
    drawMesh(m.geo, loc);
  }

  // shadows (last, blended)
  gl.useProgram(sprog);
  gl.uniformMatrix4fv(sloc.uProj, false, proj);
  gl.uniformMatrix4fv(sloc.uView, false, view);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.depthMask(false);
  for (const m of meshes) {
    if (!m.shadow) continue;
    gl.uniformMatrix4fv(sloc.uModel, false, m.model);
    drawMesh(m.geo, sloc);
  }
  gl.depthMask(true);
  gl.disable(gl.BLEND);
}

function drawMesh(g, L) {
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
}

/* -------------------------------------------------------------------- go */
function init() {
  gl = canvas.getContext('webgl', { antialias: true });
  if (!gl) { document.body.textContent = 'no webgl'; return; }

  prog = gl.createProgram();
  gl.attachShader(prog, compile(VS, gl.VERTEX_SHADER));
  gl.attachShader(prog, compile(FS, gl.FRAGMENT_SHADER));
  gl.linkProgram(prog);
  gl.useProgram(prog);
  ['uProj', 'uView', 'uModel', 'uColor', 'uEye', 'uFog'].forEach((n) => { loc[n] = gl.getUniformLocation(prog, n); });
  loc.aPos = gl.getAttribLocation(prog, 'aPos');
  loc.aNorm = gl.getAttribLocation(prog, 'aNorm');

  sprog = gl.createProgram();
  gl.attachShader(sprog, compile(SVS, gl.VERTEX_SHADER));
  gl.attachShader(sprog, compile(SFS, gl.FRAGMENT_SHADER));
  gl.linkProgram(sprog);
  gl.useProgram(sprog);
  ['uProj', 'uView', 'uModel'].forEach((n) => { sloc[n] = gl.getUniformLocation(sprog, n); });
  sloc.aPos = gl.getAttribLocation(sprog, 'aPos');
  sloc.aUV = gl.getAttribLocation(sprog, 'aUV');

  buildScene();
  resize();
  addEventListener('resize', resize);

  // Hello, slowly.
  setTimeout(() => {
    document.getElementById('hello').style.color = 'rgba(40, 40, 48, .85)';
  }, 3000);

  let last = performance.now();
  const frame = (now) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    move(dt);
    render();
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

init();
