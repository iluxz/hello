// hello: second edition — a white room, a table, a chair, and a door with
// absolutely no sense of restraint. raw webgl, no libraries.
// first person: wasd + mouse (pointer lock).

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

function hsv(h, s, v) {
  h = ((h % 1) + 1) % 1;
  const i = Math.floor(h * 6), f = h * 6 - i;
  const p = v * (1 - s), q = v * (1 - f * s), t = v * (1 - (1 - f) * s);
  return [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][i % 6];
}

/* --------------------------------------------------------------- geometry */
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
uniform vec3 uColor, uEye, uFog, uTint;
void main() {
  vec3 N = normalize(vN);
  vec3 L = normalize(vec3(0.35, 0.9, 0.3));
  float lambert = max(dot(N, L), 0.0);
  float sky = 0.5 + 0.5 * N.y;
  vec3 col = uColor * (0.64 + lambert * 0.4) * (0.86 + sky * 0.14);
  float dist = distance(uEye, vP);
  float fog = smoothstep(8.0, 30.0, dist);
  gl_FragColor = vec4(mix(col, uFog, fog) * uTint, 1.0);
}`;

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
let doorMesh = null;    // drawn with its own animated model
let doorHandle = null;  // the handle, in the door's frame
let W = 0, H = 0, dpr = 1;

const eye = { x: 0, y: 1.65, z: 3.1 };
let yaw = 0, pitch = -0.06;
let vx = 0, vz = 0;
let vy = 0, jumpY = 0, grounded = true;
let bob = 0;
let shake = 0;
const keys = {};

const ROOM = { w: 9, h: 3.2, d: 9 };
const DOOR = { x: 0, z: -4.5, w: 1.24, h: 2.2 };
const BLOCKERS = [
  // the shared wall — solid, full height, except where the door is
  { x1: -4.5, x2: -0.62, z1: -4.62, z2: -4.38, h: 3.2 },
  { x1: 0.62, x2: 4.5, z1: -4.62, z2: -4.38, h: 3.2 },
  // furniture — standable
  { x1: -0.95, x2: 0.95, z1: -1.05, z2: 0.25, h: 0.83 },   // table (room 1)
  { x1: -0.32, x2: 0.32, z1: 0.85, z2: 1.5, h: 0.5 },      // chair (room 1)
  { x1: -0.95, x2: 0.95, z1: -10.05, z2: -8.75, h: 0.83 }, // table (room 2)
  { x1: -0.32, x2: 0.32, z1: -8.1, z2: -7.5, h: 0.5 },     // chair (room 2) — the chair
  // the hall's furniture (unreachable until the room expands)
  { x1: -7.95, x2: -6.05, z1: -19.05, z2: -17.75, h: 0.83 },
  { x1: -0.95, x2: 0.95, z1: -19.05, z2: -17.75, h: 0.83 },
  { x1: 6.05, x2: 7.95, z1: -19.05, z2: -17.75, h: 0.83 },
  { x1: -7.32, x2: -6.68, z1: -17.1, z2: -16.5, h: 0.5 },
  { x1: -0.32, x2: 0.32, z1: -17.1, z2: -16.5, h: 0.5 },
  { x1: 6.68, x2: 7.32, z1: -17.1, z2: -16.5, h: 0.5 },
];
// the door itself: shut = the doorway is sealed. open = the swung slab stands
// in room 2's corner, and you can walk through the doorway.
const DOOR_SHUT = { x1: -0.62, x2: 0.62, z1: -4.62, z2: -4.38, h: 3.2 };
const DOOR_OPEN = { x1: -1.35, x2: -0.42, z1: -5.95, z2: -4.4, h: 3.2 };
let doorOpen = false;
let expanded = false;          // the room has expanded into the hall
let wallPanels = [];
let wallPanelShift = 0;        // how far the back wall panels have slid apart
const zoneHidden = { hall: true };   // zone 1 = first edition (deletable)

// the chair sequence: sit -> the door shuts -> first edition deleted -> the
// room expands into the hall of rooms
const sit = { state: 'none', t: 0 };

// the ceremony: buildup -> the most dramatic door opening ever -> settle
const ceremony = { state: 'idle', t: 0, hue: 0, angle: 0 };
const TINT_WHITE = [1, 1, 1];
let tint = [1, 1, 1];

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

function addBox(w, h, d, x, y, z, color, zone) {
  meshes.push({ geo: upload(boxGeo(w, h, d)), model: m4trans(x, y, z), color, zone });
}
function addBlob(w, d, x, z, zone) {
  meshes.push({ geo: upload(quadGeo(w, d)), model: m4trans(x, 0.012, z), shadow: true, zone });
}

function buildScene() {
  const wall = [0.95, 0.945, 0.93];
  const floorC = [0.895, 0.885, 0.865];
  const ceil = [0.985, 0.98, 0.975];
  const wood = [0.5, 0.33, 0.19];
  const woodDark = [0.42, 0.27, 0.15];

  const roomShell = (cz, zone) => {
    addBox(ROOM.w, 0.1, ROOM.d, 0, -0.05, cz, floorC, zone);
    addBox(ROOM.w, 0.1, ROOM.d, 0, ROOM.h + 0.05, cz, ceil, zone);
    addBox(0.1, ROOM.h, ROOM.d, -ROOM.w / 2, ROOM.h / 2, cz, wall, zone);
    addBox(0.1, ROOM.h, ROOM.d, ROOM.w / 2, ROOM.h / 2, cz, wall, zone);
  };
  roomShell(0, 1);      // room 1 — first edition
  roomShell(-9, 2);     // room 2 — second edition

  // the shared wall has a hole where the door lives
  addBox(3.88, ROOM.h, 0.1, -2.56, ROOM.h / 2, DOOR.z, wall, 2);
  addBox(3.88, ROOM.h, 0.1, 2.56, ROOM.h / 2, DOOR.z, wall, 2);
  addBox(DOOR.w, ROOM.h - DOOR.h, 0.1, 0, DOOR.h + (ROOM.h - DOOR.h) / 2, DOOR.z, wall, 2);

  // room 2's back wall = two panels that slide apart when the room expands
  wallPanels = [
    { geo: upload(boxGeo(4.5, ROOM.h, 0.1)), color: wall, side: -1 },
    { geo: upload(boxGeo(4.5, ROOM.h, 0.1)), color: wall, side: 1 },
  ];

  // the door itself (its own mesh — it swings)
  doorMesh = { geo: upload(boxGeo(DOOR.w, DOOR.h, 0.09)), color: [0.32, 0.24, 0.19] };
  // the handle rides in the door's own frame so it swings with it
  doorHandle = { geo: upload(boxGeo(0.06, 0.06, 0.16)), color: [0.75, 0.68, 0.45] };

  // furniture, twice, because second edition
  const furnishing = (cz, zone) => {
    const tz = cz - 0.4;
    addBox(1.9, 0.09, 1.05, 0, 0.78, tz, wood, zone);
    const leg = (ox, oz) => addBox(0.1, 0.78, 0.1, ox, 0.39, tz + oz, woodDark, zone);
    leg(-0.85, -0.42); leg(0.85, -0.42); leg(-0.85, 0.42); leg(0.85, 0.42);
    const chz = cz + 1.18;
    addBox(0.52, 0.07, 0.52, 0, 0.46, chz, wood, zone);
    addBox(0.52, 0.62, 0.07, 0, 0.78, chz + 0.23, wood, zone);
    const cleg = (ox, oz) => addBox(0.06, 0.46, 0.06, ox, 0.23, chz + oz, woodDark, zone);
    cleg(-0.2, -0.2); cleg(0.2, -0.2); cleg(-0.2, 0.2); cleg(0.2, 0.2);
    addBlob(2.6, 1.7, 0, tz, zone);
    addBlob(1.05, 1.05, 0, chz, zone);
  };
  furnishing(0, 1);
  furnishing(-9, 2);

  // the hall beyond room 2's back wall — hidden until the room expands.
  // three more rooms' worth of furniture, waiting politely.
  const HZ = -18;
  addBox(21, 0.1, 12, 0, -0.05, HZ, floorC, 'hall');
  addBox(21, 0.1, 12, 0, ROOM.h + 0.05, HZ, ceil, 'hall');
  addBox(0.1, ROOM.h, 12, -10.5, ROOM.h / 2, HZ, wall, 'hall');
  addBox(0.1, ROOM.h, 12, 10.5, ROOM.h / 2, HZ, wall, 'hall');
  addBox(21, ROOM.h, 0.1, 0, ROOM.h / 2, -24, wall, 'hall');
  for (const hx of [-7, 0, 7]) {
    addBox(1.9, 0.09, 1.05, hx, 0.78, HZ - 0.4, wood, 'hall');
    const leg = (ox, oz) => addBox(0.1, 0.78, 0.1, hx + ox, 0.39, HZ - 0.4 + oz, woodDark, 'hall');
    leg(-0.85, -0.42); leg(0.85, -0.42); leg(-0.85, 0.42); leg(0.85, 0.42);
    const chz = HZ + 1.18;
    addBox(0.52, 0.07, 0.52, hx, 0.46, chz, wood, 'hall');
    addBox(0.52, 0.62, 0.07, hx, 0.78, chz + 0.23, wood, 'hall');
    const cleg = (ox, oz) => addBox(0.06, 0.46, 0.06, hx + ox, 0.23, chz + oz, woodDark, 'hall');
    cleg(-0.2, -0.2); cleg(0.2, -0.2); cleg(-0.2, 0.2); cleg(0.2, 0.2);
    addBlob(2.6, 1.7, hx, HZ - 0.4, 'hall');
    addBlob(1.05, 1.05, hx, chz, 'hall');
  }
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
  startAmbience();
  resumeStatic();
});

// browsers keep the static hiss muted until they see a gesture
function resumeStatic() {
  const ac = initStatic.ctx;
  if (!ac) return;
  if (ac.state === 'suspended') ac.resume().catch(() => {});
  applyAudio();
}

// the room hums. the browser only lets sound start after a click, which is
// convenient, because the first click is also how you commit to being here.
function startAmbience() {
  if (startAmbience.done) return;
  startAmbience.done = true;
  const a = new Audio('assets/ambience.mp3');
  a.loop = true;
  a.volume = 0.32;
  a.play().catch(() => { startAmbience.done = false; });
  startAmbience.audio = a;
}
addEventListener('keydown', (e) => {
  if (e.key.toLowerCase() === 'm' && (startAmbience.audio || initStatic.gain)) {
    muted = !muted;
    applyAudio();
  }
});
addEventListener('mousemove', (e) => {
  if (document.pointerLockElement !== canvas) return;
  yaw -= e.movementX * 0.0022;
  pitch -= e.movementY * 0.0022;
  pitch = Math.max(-1.5, Math.min(1.5, pitch));
});

/* -------------------------------------------------------- the ceremony */
function startCeremony() {
  if (ceremony.state !== 'idle') return;
  ceremony.state = 'buildup';
  ceremony.t = 0;
  ceremony.hue = Math.random();
}

function updateCeremony(dt) {
  const flash = document.getElementById('flash');
  if (ceremony.state === 'idle') { flash.style.opacity = 0; return; }
  ceremony.t += dt;

  // during the show the colors own the ENTIRE screen
  const rgb = (v) => Math.max(0, Math.min(255, Math.round(v * 225)));
  flash.style.background = `rgb(${rgb(tint[0])}, ${rgb(tint[1])}, ${rgb(tint[2])})`;

  if (ceremony.state === 'buildup') {
    // the air gets nervous
    shake = Math.min(0.6, shake + dt * 0.9);
    const pulse = Math.max(0, Math.sin(ceremony.t * 6)) ** 2;
    flash.style.opacity = (pulse * 0.12).toFixed(3);
    tint = [1 + pulse * 0.1, 1 + pulse * 0.1, 1 + pulse * 0.16];
    if (ceremony.t >= 1.1) {
      ceremony.state = 'burst';
      ceremony.t = 0;
      // the greeting announces itself instantly and pulses through the intro
      document.getElementById('hello2').className = 'show';
      document.getElementById('hello').style.opacity = 0; // gone. forever.
    }
    return;
  }

  if (ceremony.state === 'burst') {
    // THE DOOR. THE COLORS. THE DRAMA.
    shake = 1.6;
    const p = Math.min(1, ceremony.t / 2.1);
    ceremony.angle = 1.85 * (1 - Math.pow(1 - p, 3));   // eased swing
    ceremony.hue += dt * 0.55;                           // rapid color cycling
    tint = hsv(ceremony.hue, 0.62, 1.12);
    const strobe = Math.max(0, Math.sin(ceremony.t * 21)) ** 3;
    flash.style.opacity = (strobe * 0.62).toFixed(3);
    if (ceremony.t >= 3.0) {
      ceremony.state = 'settle';
      ceremony.t = 0;
      doorOpen = true;
      document.getElementById('hello2').className = 'out'; // the intro ends
    }
    return;
  }

  if (ceremony.state === 'settle') {
    shake = Math.max(0, shake - dt * 1.6);
    const k = Math.min(1, dt * 2.2);
    tint = [tint[0] + (1 - tint[0]) * k, tint[1] + (1 - tint[1]) * k, tint[2] + (1 - tint[2]) * k];
    flash.style.opacity = Math.max(0, 0.3 - ceremony.t * 0.4);
    if (ceremony.t >= 1.4) {
      ceremony.state = 'done';
      tint = [1, 1, 1];
      flash.style.opacity = 0;
    }
  }
}

function doorModel() {
  // hinge on the left edge, swinging away from the player.
  // the slab sits from floor to lintel: center at door height, left edge at the hinge
  const hx = -DOOR.w / 2;
  return m4mul(
    m4mul(m4trans(hx, 0, DOOR.z), m4rotY(ceremony.angle)),
    m4mul(m4trans(DOOR.w / 2, 0, 0), m4trans(0, DOOR.h / 2, 0))
  );
}

/* ------------------------------------------------------------------ think */
/* ------------------------------------------------ the chair does everything */
function startSit() {
  if (sit.state !== 'none') return;
  sit.state = 'seating';
  sit.t = 0;
  vx = 0; vz = 0;
}

function updateSit(dt) {
  if (sit.state === 'none' || sit.state === 'done') return false;
  sit.t += dt;

  if (sit.state === 'seating') {
    const k = Math.min(1, dt * 4);
    eye.x += (0 - eye.x) * k;
    eye.z += (-7.82 - eye.z) * k;
    eye.y += (1.28 - eye.y) * k;
    yaw += (0 - yaw) * k;
    pitch += (-0.02 - pitch) * k;
    jumpY = 0; vy = 0;
    if (sit.t > 1.3) { sit.state = 'closing'; sit.t = 0; }
    return true;
  }

  if (sit.state === 'closing') {
    // behind you, offscreen: the door shuts
    ceremony.angle *= Math.max(0, 1 - dt * 3);
    if (sit.t > 1) {
      ceremony.angle = 0;
      doorOpen = false;
      zoneHidden[1] = true;      // the first edition is deleted. offscreen. forever.
      zoneHidden['hall'] = false; // and the rest of the building appears
      sit.state = 'expanding';
      sit.t = 0;
    }
    return true;
  }

  if (sit.state === 'expanding') {
    // in front of you: the room opens up and the building reveals itself
    const p = Math.min(1, sit.t / 2.6);
    wallPanelShift = (1 - Math.pow(1 - p, 3)) * 11;
    pitch += (0.06 - pitch) * Math.min(1, dt * 1.2);
    if (sit.t > 3.2) {
      sit.state = 'done';
      expanded = true;
      eye.y = 1.65;          // stand up. the building awaits.
    }
    return true;
  }
  return true;
}

function move(dt) {
  if (updateSit(dt)) { setOutside(eye.y > 3.2); return; }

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

  // room bounds (rooms 1+2, and the hall once the room expands)
  const lim = 0.32;
  const boundX = expanded ? 10.5 : ROOM.w / 2;
  const boundZmin = expanded ? -24 : -13.5;
  nx = Math.max(-boundX + lim, Math.min(boundX - lim, nx));
  nz = Math.max(boundZmin + lim, Math.min(ROOM.d / 2 - lim, nz));

  // everything solid: walls, furniture, and the door in its current state
  const rects = doorOpen
    ? BLOCKERS.concat([DOOR_OPEN])
    : BLOCKERS.concat([DOOR_SHUT]);

  for (const b of rects) {
    // furniture only blocks you while your feet are below its top — above it,
    // you are standing on it
    if (jumpY >= b.h - 0.12) continue;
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
  eye.x = nx;
  eye.z = nz;

  // jumping: because even a room this empty deserves airtime
  if (keys[' '] && grounded) { vy = 7.2; grounded = false; }
  vy = Math.max(-40, vy - 22 * dt);
  jumpY += vy * dt;

  // the ground under your feet: the floor, or a table you landed on
  let groundY = 0;
  for (const b of rects) {
    const cx = (b.x1 + b.x2) / 2, cz = (b.z1 + b.z2) / 2;
    if (Math.abs(eye.x - cx) < (b.x2 - b.x1) / 2 && Math.abs(eye.z - cz) < (b.z2 - b.z1) / 2) {
      groundY = Math.max(groundY, b.h);
    }
  }
  if (jumpY <= groundY && vy <= 0) {
    jumpY = groundY;
    vy = 0;
    grounded = true;
  } else if (jumpY > groundY + 0.01) {
    grounded = false;
  }

  const moving = Math.hypot(vx, vz);
  bob += dt * (4 + moving * 1.6);
  const bobY = Math.sin(bob * 2) * 0.017 * Math.min(1, moving / speed) * (grounded ? 1 : 0);
  eye.y = 1.65 + jumpY + bobY;

  // the door notices you
  const d = Math.hypot(eye.x - DOOR.x, eye.z - (DOOR.z + 1.2));
  if (ceremony.state === 'idle' && d < 2.1) startCeremony();

  // the chair invites you. it knows what it does.
  const nearChair = Math.hypot(eye.x, eye.z + 7.82) < 1.5 && sit.state === 'none' && !expanded;
  hintSay(nearChair ? 'press e to sit in the chair' : 'click to look around');
  if (nearChair && keys['e']) startSit();

  // your head is through the ceiling — welcome to the skybox. it is static.
  setOutside(eye.y > 3.2);
}

let hintCache = '';
function hintSay(t) {
  if (t === hintCache) return;
  hintCache = t;
  const el = document.getElementById('hintMain');
  if (el) el.textContent = t;
}

/* --------------------------------------------------- the skybox is static */
// stick your head out of the room and the world beyond it is television
// static: grain on the eyes, hiss in the ears. come back in and the room
// hums again.
let outside = false;
let muted = false;
let noiseImg = null, staticCtx = null;

function initStatic() {
  const c = document.getElementById('static');
  staticCtx = c.getContext('2d');
  noiseImg = staticCtx.createImageData(c.width, c.height);
  // the hiss: white noise through a highpass, gain 0 until you leave the room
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
  hp.type = 'highpass'; hp.frequency.value = 700;
  const g = ac.createGain();
  g.gain.value = 0;
  src.connect(hp); hp.connect(g); g.connect(ac.destination);
  src.start();
  initStatic.ctx = ac;
  initStatic.gain = g;
}

function setOutside(v) {
  if (v === outside) return;
  outside = v;
  document.getElementById('static').style.display = v ? 'block' : 'none';
  applyAudio();
}

// one mute switch for both worlds: room hum inside, static hiss outside
function applyAudio() {
  if (startAmbience.audio) {
    startAmbience.audio.muted = muted;
    startAmbience.audio.volume = outside ? 0 : 0.32;
  }
  if (initStatic.gain) {
    initStatic.gain.gain.value = muted ? 0 : (outside ? 0.3 : 0);
  }
}

function drawStatic() {
  const d = noiseImg.data;
  for (let i = 0; i < d.length; i += 4) {
    const v = (Math.random() * 255) | 0;
    d[i] = d[i + 1] = d[i + 2] = v;
    d[i + 3] = 255;
  }
  staticCtx.putImageData(noiseImg, 0, 0);
}

function render() {
  const shx = shake ? (Math.random() - 0.5) * shake * 0.06 : 0;
  const shy = shake ? (Math.random() - 0.5) * shake * 0.06 : 0;
  const proj = m4persp(Math.PI / 3.1, W / H, 0.05, 80);
  const view = m4mul(
    m4mul(m4rotX(-pitch), m4rotY(-yaw)),
    m4trans(-(eye.x + shx), -(eye.y + shy), -eye.z)
  );

  gl.clearColor(0.945 * tint[0], 0.94 * tint[1], 0.933 * tint[2], 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.enable(gl.DEPTH_TEST);

  gl.useProgram(prog);
  gl.uniformMatrix4fv(loc.uProj, false, proj);
  gl.uniformMatrix4fv(loc.uView, false, view);
  gl.uniform3f(loc.uEye, eye.x, eye.y, eye.z);
  gl.uniform3f(loc.uFog, 0.945, 0.94, 0.933);
  gl.uniform3f(loc.uTint, tint[0], tint[1], tint[2]);

  for (const m of meshes) {
    if (m.hidden || (m.zone && zoneHidden[m.zone])) continue;
    if (m.shadow) continue;
    gl.uniformMatrix4fv(loc.uModel, false, m.model);
    gl.uniform3fv(loc.uColor, m.color);
    drawMesh(m.geo, loc);
  }
  // the door, mid-swing — handle riding along in its frame
  const dm = doorModel();
  gl.uniformMatrix4fv(loc.uModel, false, dm);
  gl.uniform3fv(loc.uColor, doorMesh.color);
  drawMesh(doorMesh.geo, loc);
  gl.uniformMatrix4fv(loc.uModel, false, m4mul(dm, m4trans(DOOR.w / 2 - 0.18, 0, 0.1)));
  gl.uniform3fv(loc.uColor, doorHandle.color);
  drawMesh(doorHandle.geo, loc);
  // room 2's back wall panels slide apart and the hall appears
  for (const wp of wallPanels) {
    gl.uniformMatrix4fv(loc.uModel, false,
      m4trans(wp.side * (2.25 + wallPanelShift), ROOM.h / 2, -13.5));
    gl.uniform3fv(loc.uColor, wp.color);
    drawMesh(wp.geo, loc);
  }

  gl.useProgram(sprog);
  gl.uniformMatrix4fv(sloc.uProj, false, proj);
  gl.uniformMatrix4fv(sloc.uView, false, view);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.depthMask(false);
  for (const m of meshes) {
    if (!m.shadow || (m.zone && zoneHidden[m.zone])) continue;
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
  ['uProj', 'uView', 'uModel', 'uColor', 'uEye', 'uFog', 'uTint'].forEach((n) => { loc[n] = gl.getUniformLocation(prog, n); });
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
  initStatic();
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
    updateCeremony(dt);
    render();
    if (outside) drawStatic();
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

init();
