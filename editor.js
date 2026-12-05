// hello map editor — the building, in your hands. the same engine the game
// runs on, so what you see here is exactly what ships. click things, drag
// arrows, right-click the world, save, and walk it.

const { scene, renderer, geo, Node } = Eng;

/* -------------------------------------------------------------------- state */
// the map is the world as data. this is what saves, exports and imports.
let map = {
  name: 'untitled',
  spawn: { x: 0, y: 1.65, z: 3, yaw: 0 },
  boxes: [],
  doors: [],
  water: [],
};

const cam = { x: 8, y: 10, z: 15, yaw: 0.62, pitch: -0.52, shake: 0 };
let selection = [];        // [{ kind, i }] — the last one is the primary
let tool = 'move';         // move | resize | rotate
let fogOn = true;
let nodes = [];            // scene nodes for the current data
let pickables = [];        // click targets: { kind, i, x1..z2 }
let gridGroup = null;
let speed = 9;
const keys = {};
let drag = null;           // { type: 'look'|'axis'|'resize'|'rotate', ... }

// undo history: the whole map as a string, remembered and forgiven
const undoStack = [];
const redoStack = [];

const AXES = [
  { dir: [1, 0, 0], color: [0.95, 0.3, 0.3] },
  { dir: [0, 1, 0], color: [0.4, 0.9, 0.45] },
  { dir: [0, 0, 1], color: [0.38, 0.55, 0.98] },
];
let gizmoNodes = [];       // the three arrows
let ringNodes = [];        // the rotation ring

/* ------------------------------------------------------------ the selection */
function itemOf(s) {
  return s.kind === 'spawn' ? map.spawn
    : s.kind === 'box' ? map.boxes[s.i]
    : s.kind === 'door' ? map.doors[s.i]
    : map.water[s.i];
}
function primary() { return selection[selection.length - 1] || null; }
function item() { const p = primary(); return p ? itemOf(p) : null; }
function isSelected(kind, i) {
  return selection.some((s) => s.kind === kind && s.i === i);
}

function select(kind, i, additive) {
  if (additive) {
    const at = selection.findIndex((s) => s.kind === kind && s.i === i);
    if (at >= 0) selection.splice(at, 1);
    else selection.push({ kind, i });
  } else {
    selection = [{ kind, i }];
  }
  rebuild();
}

function selectAll() {
  selection = [];
  map.boxes.forEach((b, i) => selection.push({ kind: 'box', i }));
  map.doors.forEach((d, i) => selection.push({ kind: 'door', i }));
  map.water.forEach((w, i) => selection.push({ kind: 'water', i }));
  rebuild();
}

/* ------------------------------------------------------------------ undo */
function pushUndo() {
  undoStack.push(JSON.stringify(map));
  if (undoStack.length > 100) undoStack.shift();
  redoStack.length = 0;
}

function undo() {
  if (!undoStack.length) { toast('nothing to undo'); return; }
  redoStack.push(JSON.stringify(map));
  map = JSON.parse(undoStack.pop());
  selection = [];
  syncName();
  rebuild();
}

function redo() {
  if (!redoStack.length) { toast('nothing to redo'); return; }
  undoStack.push(JSON.stringify(map));
  map = JSON.parse(redoStack.pop());
  selection = [];
  syncName();
  rebuild();
}

function syncName() {
  document.getElementById('mapName').value = map.name;
}

/* -------------------------------------------------------------------- grid */
function buildGrid() {
  gridGroup = new Node();
  scene.root.add(gridGroup);
  const line = (w, d, x, z) => {
    gridGroup.add(new Node({
      x, y: 0.012, z,
      color: [0.36, 0.38, 0.42],
      mesh: renderer.upload(geo.bevelBoxGeo(w, 0.02, d, 0.006, [x, 0.012, z])),
    }));
  };
  for (let i = -40; i <= 40; i += 2) {
    line(80, 0.05, 0, i);
    line(0.05, 80, i, 0);
  }
}

/* ------------------------------------------------------------------- gizmo */
// three arrows and a ring. every editor since time began has these. they are
// overlay nodes — always on top, never hiding inside their own object.
function buildGizmo() {
  for (let a = 0; a < 3; a++) {
    const shaft = new Node({ color: AXES[a].color, visible: false, overlay: true });
    const tip = new Node({ color: AXES[a].color, visible: false, overlay: true });
    const along = (w, h, d) => renderer.upload(geo.bevelBoxGeo(w, h, d, 0.012, [0, 0, 0]));
    if (a === 0) { shaft.mesh = along(0.8, 0.075, 0.075); tip.mesh = along(0.2, 0.17, 0.17); }
    if (a === 1) { shaft.mesh = along(0.075, 0.8, 0.075); tip.mesh = along(0.17, 0.2, 0.17); }
    if (a === 2) { shaft.mesh = along(0.075, 0.075, 0.8); tip.mesh = along(0.17, 0.17, 0.2); }
    scene.root.add(shaft);
    scene.root.add(tip);
    gizmoNodes.push({ shaft, tip, axis: a });
  }
  for (let i = 0; i < 18; i++) {
    const seg = new Node({
      color: [0.95, 0.82, 0.42], visible: false, overlay: true,
      mesh: renderer.upload(geo.bevelBoxGeo(0.3, 0.045, 0.075, 0.012, [0, 0, 0])),
    });
    scene.root.add(seg);
    ringNodes.push(seg);
  }
}

function centerOf(s) {
  const it = itemOf(s);
  if (s.kind === 'box') return [it.x, it.y, it.z];
  if (s.kind === 'door') {
    const ry = (it.ry || 0) * Math.PI / 180;
    const w = it.w || 1.24;
    return [it.x + Math.cos(ry) * w / 2, (it.h || 2.2) / 2, it.z - Math.sin(ry) * w / 2];
  }
  if (s.kind === 'water') return [(it.x1 + it.x2) / 2, it.y == null ? -0.1 : it.y, (it.z1 + it.z2) / 2];
  return [it.x, it.y, it.z];
}

function selCenter() {
  const p = primary();
  return p ? centerOf(p) : null;
}

// the middle of everything selected — where a group turns
function pivot() {
  const cs = selection.filter((s) => s.kind !== 'spawn').map(centerOf);
  if (!cs.length) return selCenter();
  return [0, 1, 2].map((k) => cs.reduce((a, c) => a + c[k], 0) / cs.length);
}

function updateGizmo() {
  const center = selCenter();
  const showArrows = center && tool !== 'rotate';
  const showRing = center && tool === 'rotate' && primary().kind !== 'spawn';
  for (const g of gizmoNodes) {
    g.shaft.visible = !!showArrows;
    g.tip.visible = !!showArrows;
    if (!showArrows) continue;
    // in resize mode the arrows sit on the + faces and pull them
    let base = center.slice();
    if (tool === 'resize') {
      const it = item();
      const ry = primary().kind === 'box' ? (it.ry || 0) * Math.PI / 180 : 0;
      const ext = primary().kind === 'box' ? [it.w / 2, it.h / 2, it.d / 2]
        : primary().kind === 'door' ? [(it.w || 1.24) / 2, 0, 0]
        : [(it.x2 - it.x1) / 2, 0.3, (it.z2 - it.z1) / 2];
      const c = Math.cos(ry), s = Math.sin(ry);
      const d = AXES[g.axis].dir;
      const ex = d[0] * ext[0], ey = d[1] * ext[1], ez = d[2] * ext[2];
      base = [
        center[0] + ex * c + ez * s,
        center[1] + ey,
        center[2] - ex * s + ez * c,
      ];
    }
    const d = AXES[g.axis].dir;
    const put = (node, t) => {
      node.x = base[0] + d[0] * t;
      node.y = base[1] + d[1] * t;
      node.z = base[2] + d[2] * t;
    };
    put(g.shaft, 0.3);
    put(g.tip, 0.8);
  }
  const pv = pivot();
  ringNodes.forEach((seg, i) => {
    seg.visible = !!showRing;
    if (!showRing) return;
    const a = (i / ringNodes.length) * Math.PI * 2;
    seg.x = pv[0] + Math.cos(a) * 1.15;
    seg.y = pv[1];
    seg.z = pv[2] + Math.sin(a) * 1.15;
    seg.ry = -a;
  });
}

/* ------------------------------------------------------------- rebuilding */
function rebuild() {
  for (const n of nodes) scene.remove(n);
  nodes = [];
  pickables = [];

  map.boxes.forEach((b, i) => {
    const isSel = isSelected('box', i);
    const n = scene.box(b.w, b.h, b.d, b.x, b.y, b.z,
      isSel ? [1.15, 1.08, 0.7] : (b.color || [0.92, 0.91, 0.89]),
      null, b.tex || null, b.r == null ? 0.02 : b.r);
    const ry = (b.ry || 0) * Math.PI / 180;
    if (ry) n.ry = ry;
    nodes.push(n);
    const c = Math.abs(Math.cos(ry)), s = Math.abs(Math.sin(ry));
    const fw = b.w * c + b.d * s, fd = b.w * s + b.d * c;
    pickables.push({
      kind: 'box', i,
      x1: b.x - fw / 2, x2: b.x + fw / 2,
      y1: b.y - b.h / 2, y2: b.y + b.h / 2,
      z1: b.z - fd / 2, z2: b.z + fd / 2,
    });
  });

  map.doors.forEach((d, i) => {
    const isSel = isSelected('door', i);
    const col = isSel ? [1.15, 1.08, 0.7] : [0.32, 0.24, 0.19];
    const w = d.w || 1.24, h = d.h || 2.2;
    const ry = (d.ry || 0) * Math.PI / 180;
    const hinge = new Node({ x: d.x, z: d.z, ry });
    scene.root.add(hinge);
    nodes.push(hinge);
    const part = (pw, ph, pd, px, py, pz, r) => {
      hinge.add(new Node({
        x: px, y: py, z: pz, color: col,
        mesh: renderer.upload(geo.bevelBoxGeo(pw, ph, pd, r, [px, py, pz])),
      }));
    };
    part(w, h, 0.09, w / 2, h / 2, 0, 0.025);
    const sw = w * 0.63, sh = h * 0.33;
    part(sw, sh, 0.03, w / 2, h * 0.72, 0.055, 0.02);
    part(sw, sh, 0.03, w / 2, h * 0.28, 0.055, 0.02);
    const c = Math.cos(ry), s = -Math.sin(ry);
    pickables.push({
      kind: 'door', i,
      x1: Math.min(d.x, d.x + c * w) - 0.2, x2: Math.max(d.x, d.x + c * w) + 0.2,
      y1: 0, y2: h,
      z1: Math.min(d.z, d.z + s * w) - 0.2, z2: Math.max(d.z, d.z + s * w) + 0.2,
    });
  });

  map.water.forEach((w, i) => {
    const isSel = isSelected('water', i);
    const y = w.y == null ? -0.1 : w.y;
    const n = scene.box(w.x2 - w.x1, 0.06, w.z2 - w.z1,
      (w.x1 + w.x2) / 2, y, (w.z1 + w.z2) / 2,
      isSel ? [1.15, 1.08, 0.7] : [1, 1, 1]);
    if (!isSel) n.mat = 'water';
    nodes.push(n);
    pickables.push({
      kind: 'water', i,
      x1: w.x1, x2: w.x2, y1: y - 0.05, y2: y + 0.05,
      z1: w.z1, z2: w.z2,
    });
  });

  // the spawn: a pale blue pillar so you always know where the world begins
  const sp = map.spawn;
  const marker = scene.box(0.3, 1.8, 0.3, sp.x, sp.y - 0.9 + 0.02, sp.z,
    isSelected('spawn', 0) ? [1.15, 1.08, 0.7] : [0.35, 0.72, 0.95], null, null, 0.03);
  nodes.push(marker);
  pickables.push({
    kind: 'spawn', i: 0,
    x1: sp.x - 0.3, x2: sp.x + 0.3,
    y1: sp.y - 1.1, y2: sp.y + 0.8,
    z1: sp.z - 0.3, z2: sp.z + 0.3,
  });

  updateGizmo();
  renderList();
  renderProps();
}

/* ------------------------------------------------------------------- lists */
function renderList() {
  const el = document.getElementById('list');
  const rows = [];
  const row = (kind, i, label) =>
    '<div class="row' + (kind === 'spawn' ? ' spawn' : '') + (isSelected(kind, i) ? ' sel' : '') +
    '" data-kind="' + kind + '" data-i="' + i + '">' + label + '</div>';
  rows.push(row('spawn', 0, 'spawn &middot; ' +
    [map.spawn.x, map.spawn.y, map.spawn.z].map((v) => Math.round(v * 100) / 100).join(', ')));
  map.boxes.forEach((b, i) => rows.push(row('box', i, 'box ' + i +
    ' &middot; ' + [b.x, b.y, b.z].map((v) => Math.round(v * 10) / 10).join(', '))));
  map.doors.forEach((d, i) => rows.push(row('door', i, 'door ' + i +
    ' &middot; ' + [d.x, d.z].map((v) => Math.round(v * 10) / 10).join(', '))));
  map.water.forEach((w, i) => rows.push(row('water', i, 'water ' + i +
    ' &middot; ' + [w.x1, w.z1].map((v) => Math.round(v * 10) / 10).join(', '))));
  el.innerHTML = rows.join('');
  el.querySelectorAll('.row').forEach((r) => {
    r.addEventListener('click', (e) => {
      select(r.getAttribute('data-kind'), +r.getAttribute('data-i'), e.shiftKey);
    });
  });
}

/* --------------------------------------------------------------- the facts */
function num(label, key, obj, step) {
  return '<div class="field"><label>' + label + '</label>' +
    '<input type="number" step="' + (step || 0.1) + '" data-key="' + key + '" value="' +
    (Math.round((obj[key] || 0) * 1000) / 1000) + '"></div>';
}

function renderProps() {
  const head = document.getElementById('propHead');
  const el = document.getElementById('props');
  if (!selection.length) {
    head.textContent = 'nothing selected';
    el.innerHTML = '<div class="field"><label>tip</label><span style="opacity:.6">click something, shift-click more, or right-click the world to build.</span></div>';
    return;
  }

  // many things at once: paint them together
  if (selection.length > 1) {
    head.textContent = selection.length + ' things selected';
    const boxSel = selection.filter((s) => s.kind === 'box');
    let html = '<div class="field"><label>move</label><span style="opacity:.6">drag an arrow &mdash; they all follow.</span></div>';
    if (boxSel.length) {
      const first = itemOf(boxSel[0]);
      html += '<div class="field"><label>color all</label><input type="color" data-color value="' + toHex(first.color || [0.92, 0.91, 0.89]) + '"></div>';
      html += '<div class="field"><label>texture all</label><select data-key="tex">' +
        ['', 'wall', 'floor', 'ceiling', 'wood', 'woodDark', 'pool'].map((t) =>
          '<option value="' + t + '"' + ((first.tex || '') === t ? ' selected' : '') + '>' + (t || '(none)') + '</option>').join('') +
        '</select></div>';
    }
    el.innerHTML = html;
    el.querySelectorAll('input, select').forEach((inp) => {
      inp.addEventListener('change', () => {
        pushUndo();
        selection.forEach((s) => {
          if (s.kind !== 'box') return;
          const b = itemOf(s);
          if (inp.hasAttribute('data-color')) b.color = fromHex(inp.value);
          else if (inp.getAttribute('data-key') === 'tex') b.tex = inp.value || null;
        });
        rebuild();
      });
    });
    return;
  }

  const p = primary();
  const it = item();
  head.textContent = p.kind + (p.kind === 'spawn' ? '' : ' ' + p.i);

  let html = '';
  if (p.kind === 'box') {
    html += num('x', 'x', it) + num('y', 'y', it) + num('z', 'z', it);
    html += num('width', 'w', it) + num('height', 'h', it) + num('depth', 'd', it);
    html += num('rotate', 'ry', it, 5);
    html += num('bevel', 'r', it, 0.005);
    html += '<div class="field"><label>color</label><input type="color" data-color value="' + toHex(it.color || [0.92, 0.91, 0.89]) + '"></div>';
    html += '<div class="field"><label>texture</label><select data-key="tex">' +
      ['', 'wall', 'floor', 'ceiling', 'wood', 'woodDark', 'pool'].map((t) =>
        '<option value="' + t + '"' + ((it.tex || '') === t ? ' selected' : '') + '>' + (t || '(none)') + '</option>').join('') +
      '</select></div>';
    html += '<div class="field"><label>solid</label><input type="checkbox" data-key="solid"' + (it.solid ? ' checked' : '') + '></div>';
    html += num('stand on', 'top', it);
  } else if (p.kind === 'door') {
    html += num('x', 'x', it) + num('z', 'z', it);
    html += '<div class="field"><label>facing</label><select data-key="ry">' +
      [0, 90, 180, 270].map((a) => '<option value="' + a + '"' + ((it.ry | 0) === a ? ' selected' : '') + '>' + a + '&deg;</option>').join('') +
      '</select></div>';
    html += '<div class="field"><label>swing</label><select data-key="swing">' +
      [90, -90].map((a) => '<option value="' + a + '"' + ((it.swing || 90) === a ? ' selected' : '') + '>' + (a > 0 ? 'left' : 'right') + '</option>').join('') +
      '</select></div>';
    html += num('width', 'w', it) + num('height', 'h', it);
  } else if (p.kind === 'water') {
    html += num('x1', 'x1', it) + num('x2', 'x2', it) + num('z1', 'z1', it) + num('z2', 'z2', it);
    html += num('surface', 'y', it) + num('bottom', 'floor', it);
  } else {
    html += num('x', 'x', it) + num('y', 'y', it) + num('z', 'z', it);
    html += num('yaw', 'yaw', it, 5);
  }
  el.innerHTML = html;

  el.querySelectorAll('input, select').forEach((inp) => {
    inp.addEventListener('change', () => {
      pushUndo();
      const key = inp.getAttribute('data-key');
      if (inp.hasAttribute('data-color')) {
        it.color = fromHex(inp.value);
      } else if (inp.type === 'checkbox') {
        it[key] = inp.checked;
      } else if (key === 'tex') {
        it.tex = inp.value || null;
      } else {
        it[key] = +inp.value;
      }
      rebuild();
    });
  });
}

function toHex(c) {
  return '#' + c.map((v) => ('0' + Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16)).slice(-2)).join('');
}
function fromHex(h) {
  return [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];
}

function setTool(t) {
  tool = t;
  document.querySelectorAll('[data-tool]').forEach((b) => {
    b.classList.toggle('active', b.getAttribute('data-tool') === t);
  });
  updateGizmo();
}

function toggleFog() {
  fogOn = !fogOn;
  renderer.fogRange = fogOn ? [8, 30] : [100000, 200000];
  const b = document.getElementById('btnFog');
  b.classList.toggle('active', !fogOn);
  b.textContent = fogOn ? 'fog' : 'fog off';
  toast(fogOn ? 'fog is back' : 'fog removed — the far walls thank you');
}

/* ------------------------------------------------------------- edit actions */
function focusPoint(dist) {
  const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
  const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw);
  return {
    x: cam.x - cp * sy * dist,
    y: cam.y + sp * dist,
    z: cam.z - cp * cy * dist,
  };
}

function snap(v) { return Math.round(v * 4) / 4; }

function addBoxAt(p) {
  pushUndo();
  map.boxes.push({
    w: 2, h: 2.5, d: 0.3,
    x: snap(p.x), y: snap(p.y), z: snap(p.z),
    color: [0.93, 0.92, 0.9], tex: 'wall', r: 0.02,
    solid: true, ry: 0,
  });
  select('box', map.boxes.length - 1);
}

function addDoorAt(p) {
  pushUndo();
  map.doors.push({
    x: snap(p.x), z: snap(p.z),
    ry: 0, swing: 90, w: 1.24, h: 2.2,
  });
  select('door', map.doors.length - 1);
}

function addWaterAt(p) {
  pushUndo();
  map.water.push({
    x1: snap(p.x) - 3, x2: snap(p.x) + 3,
    z1: snap(p.z) - 3, z2: snap(p.z) + 3,
    y: -0.1, floor: -1.9,
  });
  select('water', map.water.length - 1);
}

function deleteSel() {
  const doomed = selection.filter((s) => s.kind !== 'spawn');
  if (!doomed.length) return;
  pushUndo();
  // highest index first so the indices stay honest
  const byKind = { box: [], door: [], water: [] };
  doomed.forEach((s) => byKind[s.kind].push(s.i));
  Object.keys(byKind).forEach((k) => {
    byKind[k].sort((a, b) => b - a).forEach((i) => {
      (k === 'box' ? map.boxes : k === 'door' ? map.doors : map.water).splice(i, 1);
    });
  });
  selection = [];
  rebuild();
}

function duplicateSel() {
  const copies = selection.filter((s) => s.kind !== 'spawn');
  if (!copies.length) return;
  pushUndo();
  const fresh = [];
  copies.forEach((s) => {
    const arr = s.kind === 'box' ? map.boxes : s.kind === 'door' ? map.doors : map.water;
    const copy = JSON.parse(JSON.stringify(itemOf(s)));
    if (copy.x != null) copy.x += 1;
    if (copy.x1 != null) { copy.x1 += 1; copy.x2 += 1; }
    arr.push(copy);
    fresh.push({ kind: s.kind, i: arr.length - 1 });
  });
  selection = fresh;
  rebuild();
}

function nudge(dx, dy, dz) {
  if (!selection.length) return;
  pushUndo();
  selection.forEach((s) => {
    const it = itemOf(s);
    if (s.kind === 'water') {
      it.x1 += dx; it.x2 += dx; it.z1 += dz; it.z2 += dz;
      it.y += dy; it.floor += dy;
    } else {
      it.x = (it.x || 0) + dx;
      it.z = (it.z || 0) + dz;
      if (it.y != null) it.y += dy;
    }
  });
  rebuild();
}

/* ---------------------------------------------------------------- picking */
function rayDir(mx, my) {
  const ndcX = (mx / renderer.W) * 2 - 1;
  const ndcY = -((my / renderer.H) * 2 - 1);
  const t = Math.tan(renderer.fov / 2);
  const aspect = renderer.W / renderer.H;
  const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw);
  const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
  const fwd = [-cp * sy, sp, -cp * cy];
  const right = [cy, 0, -sy];
  const up = [sp * sy, cp, sp * cy];
  const d = [
    fwd[0] + right[0] * ndcX * t * aspect + up[0] * ndcY * t,
    fwd[1] + right[1] * ndcX * t * aspect + up[1] * ndcY * t,
    fwd[2] + right[2] * ndcX * t * aspect + up[2] * ndcY * t,
  ];
  const len = Math.hypot(d[0], d[1], d[2]) || 1;
  return [d[0] / len, d[1] / len, d[2] / len];
}

function rayBox(o, d, b) {
  let tmin = -Infinity, tmax = Infinity;
  const oo = [o[0], o[1], o[2]], dd = [d[0], d[1], d[2]];
  const lo = [b.x1, b.y1, b.z1], hi = [b.x2, b.y2, b.z2];
  for (let i = 0; i < 3; i++) {
    if (Math.abs(dd[i]) < 1e-8) {
      if (oo[i] < lo[i] || oo[i] > hi[i]) return -1;
    } else {
      let t1 = (lo[i] - oo[i]) / dd[i], t2 = (hi[i] - oo[i]) / dd[i];
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      if (t1 > tmin) tmin = t1;
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) return -1;
    }
  }
  return tmin >= 0 ? tmin : (tmax >= 0 ? 0.01 : -1);
}

function pick(mx, my, additive) {
  const d = rayDir(mx, my);
  const o = [cam.x, cam.y, cam.z];
  let best = null, bestT = Infinity;
  for (const p of pickables) {
    const t = rayBox(o, d, p);
    if (t >= 0 && t < bestT) { bestT = t; best = p; }
  }
  if (best) select(best.kind, best.i, additive);
  else if (!additive) { selection = []; rebuild(); }
}

// where does this click land on the floor of the world?
function groundPoint(mx, my) {
  const d = rayDir(mx, my);
  const o = [cam.x, cam.y, cam.z];
  let bestT = Infinity;
  for (const p of pickables) {
    const t = rayBox(o, d, p);
    if (t >= 0 && t < bestT) bestT = t;
  }
  if (d[1] < -1e-6) {
    const t = -o[1] / d[1];
    if (t > 0 && t < bestT) bestT = t;
  }
  if (!isFinite(bestT)) bestT = 8;
  return { x: o[0] + d[0] * bestT, y: Math.max(0, o[1] + d[1] * bestT), z: o[2] + d[2] * bestT };
}

// grab an arrow: a fat slab around each axis shaft
function pickAxis(mx, my) {
  if (!selection.length || tool === 'rotate') return -1;
  const d = rayDir(mx, my);
  const o = [cam.x, cam.y, cam.z];
  const center = selCenter();
  let bestAxis = -1, bestT = Infinity;
  for (let a = 0; a < 3; a++) {
    const dir = AXES[a].dir;
    const base = center.slice();
    if (tool === 'resize') {
      const it = item();
      const ry = primary().kind === 'box' ? (it.ry || 0) * Math.PI / 180 : 0;
      const ext = primary().kind === 'box' ? [it.w / 2, it.h / 2, it.d / 2]
        : primary().kind === 'door' ? [(it.w || 1.24) / 2, 0, 0]
        : [(it.x2 - it.x1) / 2, 0.3, (it.z2 - it.z1) / 2];
      const c = Math.cos(ry), s = Math.sin(ry);
      const ex = dir[0] * ext[0], ez = dir[2] * ext[2];
      base[0] += ex * c + ez * s;
      base[1] += dir[1] * ext[1];
      base[2] += -ex * s + ez * c;
    }
    const fat = 0.22;
    const p = {
      x1: Math.min(base[0], base[0] + dir[0] * 0.9) - fat,
      x2: Math.max(base[0], base[0] + dir[0] * 0.9) + fat,
      y1: Math.min(base[1], base[1] + dir[1] * 0.9) - fat,
      y2: Math.max(base[1], base[1] + dir[1] * 0.9) + fat,
      z1: Math.min(base[2], base[2] + dir[2] * 0.9) - fat,
      z2: Math.max(base[2], base[2] + dir[2] * 0.9) + fat,
    };
    const t = rayBox(o, d, p);
    if (t >= 0 && t < bestT) { bestT = t; bestAxis = a; }
  }
  return bestAxis;
}

// the drag math: project the mouse onto the camera plane, then onto the axis
function planeHit(mx, my, center) {
  const d = rayDir(mx, my);
  const o = [cam.x, cam.y, cam.z];
  const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
  const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw);
  const n = [-cp * sy, sp, -cp * cy];   // camera forward = plane normal
  const denom = d[0] * n[0] + d[1] * n[1] + d[2] * n[2];
  if (Math.abs(denom) < 1e-6) return null;
  const t = ((center[0] - o[0]) * n[0] + (center[1] - o[1]) * n[1] + (center[2] - o[2]) * n[2]) / denom;
  return [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t];
}

/* --------------------------------------------------------------- the menu */
// right-click the world and it offers to build there. no topbar pilgrimages.
function showMenu(x, y) {
  hideMenu();
  const gp = groundPoint(x, y);
  const el = document.createElement('div');
  el.id = 'ctxmenu';
  el.style.left = Math.min(x, window.innerWidth - 190) + 'px';
  el.style.top = Math.min(y, window.innerHeight - 280) + 'px';
  const rows = [
    ['add box here', () => addBoxAt(gp)],
    ['add door here', () => addDoorAt(gp)],
    ['add water here', () => addWaterAt(gp)],
    ['-', null],
    ['tool: move (1)', () => setTool('move')],
    ['tool: resize (2)', () => setTool('resize')],
    ['tool: rotate (3)', () => setTool('rotate')],
    ['-', null],
    ['select all (ctrl+a)', selectAll],
    ['duplicate (ctrl+d)', duplicateSel],
    ['delete (del)', deleteSel],
    ['undo (ctrl+z)', undo],
  ];
  el.innerHTML = rows.map((r, i) => r[0] === '-' ? '<div class="sep"></div>' :
    '<button data-i="' + i + '">' + r[0] + '</button>').join('');
  el.querySelectorAll('button').forEach((b) => {
    b.addEventListener('click', () => {
      rows[+b.getAttribute('data-i')][1]();
      hideMenu();
    });
  });
  document.body.appendChild(el);
}

function hideMenu() {
  const el = document.getElementById('ctxmenu');
  if (el) el.remove();
}

/* ----------------------------------------------------------------- saving */
// .mapdat: this world's own format. a magic header over the json so the
// engine and the editor always know what they are holding.
function toMapdat() {
  map.name = document.getElementById('mapName').value || 'untitled';
  return {
    format: 'mapdat',
    version: 1,
    name: map.name,
    spawn: map.spawn,
    boxes: map.boxes,
    doors: map.doors,
    water: map.water,
  };
}

function fromMapdat(data) {
  if (!data || typeof data !== 'object') throw new Error('not a mapdat');
  if (data.format && data.format !== 'mapdat') throw new Error('not a mapdat');
  return {
    name: data.name || 'imported',
    spawn: data.spawn || { x: 0, y: 1.65, z: 3, yaw: 0 },
    boxes: data.boxes || [],
    doors: data.doors || [],
    water: data.water || [],
  };
}

function toast(msg, bad) {
  const el = document.getElementById('status');
  el.textContent = msg;
  el.className = 'show' + (bad ? ' bad' : '');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { el.className = ''; }, 2600);
}

function saveToGame() {
  fetch('/save', { method: 'POST', body: JSON.stringify(toMapdat()) })
    .then((r) => {
      if (r.ok) toast('saved to game — test play to walk it');
      else throw new Error('bad response');
    })
    .catch(() => toast('could not save — run this from HelloMapEditor.exe', true));
}

function exportJson() {
  const blob = new Blob([JSON.stringify(toMapdat(), null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = map.name.replace(/[^a-z0-9_-]+/gi, '_') + '.mapdat';
  a.click();
}

function importJson(file) {
  const r = new FileReader();
  r.onload = () => {
    try {
      pushUndo();
      map = fromMapdat(JSON.parse(r.result));
      syncName();
      selection = [];
      rebuild();
      toast('imported ' + map.name);
    } catch (e) {
      toast('that is not a .mapdat', true);
    }
  };
  r.readAsText(file);
}

/* ------------------------------------------------------------------ hooks */
function hook() {
  const canvas = document.getElementById('gl');

  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('mousedown', (e) => {
    hideMenu();
    if (e.button === 2) {
      drag = { type: 'look', sx: e.clientX, sy: e.clientY, moved: 0 };
    } else if (e.button === 0) {
      // arrows come first: they live on top of the world
      const axis = pickAxis(e.clientX, e.clientY);
      if (axis >= 0) {
        const center = selCenter();
        const hit = planeHit(e.clientX, e.clientY, center);
        pushUndo();
        drag = {
          type: tool === 'resize' ? 'resize' : 'axis',
          axis, startHit: hit,
          starts: selection.map((s) => ({ s, copy: JSON.parse(JSON.stringify(itemOf(s))) })),
          startMouse: [e.clientX, e.clientY],
        };
      } else if (tool === 'rotate' && selection.length && primary().kind !== 'spawn') {
        // clicking the selection starts a turn
        const had = selection.map((s) => s.kind + ':' + s.i).join(',');
        pick(e.clientX, e.clientY, e.shiftKey);
        const now = selection.map((s) => s.kind + ':' + s.i).join(',');
        if (now === had && selection.length) {
          pushUndo();
          drag = {
            type: 'rotate',
            startMouse: [e.clientX, e.clientY],
            startDeg: (itemOf(primary()).ry || 0),
            starts: selection.map((s) => ({ s, copy: JSON.parse(JSON.stringify(itemOf(s))) })),
            pivot: pivot(),
          };
        }
      } else {
        pick(e.clientX, e.clientY, e.shiftKey);
      }
    }
  });

  addEventListener('mouseup', (e) => {
    if (drag && drag.type === 'look') {
      if (drag.moved < 6) showMenu(e.clientX, e.clientY);
    } else if (drag) {
      rebuild();
    }
    drag = null;
  });

  addEventListener('mousemove', (e) => {
    if (!drag) return;
    if (drag.type === 'look') {
      drag.moved += Math.abs(e.movementX) + Math.abs(e.movementY);
      cam.yaw -= e.movementX * 0.0032;
      cam.pitch -= e.movementY * 0.0032;
      cam.pitch = Math.max(-1.5, Math.min(1.5, cam.pitch));
    } else if (drag.type === 'rotate') {
      const dx = e.clientX - drag.startMouse[0];
      let deg = drag.startDeg + dx * 0.45;
      deg = Math.round(deg / 15) * 15;
      const dRad = (deg - drag.startDeg) * Math.PI / 180;
      const pv = drag.pivot;
      drag.starts.forEach((st) => {
        const it = itemOf(st.s);
        if (st.s.kind === 'door') {
          it.ry = deg;
          it.x = st.copy.x; it.z = st.copy.z;
          // doors swing around their hinge, not the group
          return;
        }
        if (it.ry == null) return;
        it.ry = deg;
        const dxr = st.copy.x - pv[0], dzr = st.copy.z - pv[2];
        it.x = pv[0] + dxr * Math.cos(dRad) + dzr * Math.sin(dRad);
        it.z = pv[2] - dxr * Math.sin(dRad) + dzr * Math.cos(dRad);
      });
      rebuild();
    } else {
      // moving or resizing along one honest axis
      const center = selCenter();
      const hit = planeHit(e.clientX, e.clientY, center);
      if (!hit || !drag.startHit) return;
      const delta = [hit[0] - drag.startHit[0], hit[1] - drag.startHit[1], hit[2] - drag.startHit[2]];
      const dir = AXES[drag.axis].dir;
      const proj = delta[0] * dir[0] + delta[1] * dir[1] + delta[2] * dir[2];
      drag.starts.forEach((st) => {
        const it = itemOf(st.s);
        const s = st.copy;
        if (drag.type === 'axis') {
          if (st.s.kind === 'water') {
            it.x1 = s.x1 + dir[0] * proj; it.x2 = s.x2 + dir[0] * proj;
            it.y = s.y + dir[1] * proj;
            it.floor = s.floor + dir[1] * proj;
            it.z1 = s.z1 + dir[2] * proj; it.z2 = s.z2 + dir[2] * proj;
          } else {
            if (it.x != null && dir[0]) it.x = s.x + proj;
            if (it.y != null && dir[1]) it.y = s.y + proj;
            if (it.z != null && dir[2]) it.z = s.z + proj;
          }
        } else {
          // resize: the grabbed face moves, the far face holds still
          if (st.s.kind === 'box') {
            if (drag.axis === 0) { it.w = Math.max(0.05, s.w + proj); it.x = s.x + proj / 2; }
            if (drag.axis === 1) { it.h = Math.max(0.05, s.h + proj); it.y = s.y + proj / 2; }
            if (drag.axis === 2) { it.d = Math.max(0.05, s.d + proj); it.z = s.z + proj / 2; }
          } else if (st.s.kind === 'water') {
            if (drag.axis === 0) it.x2 = s.x2 + proj;
            if (drag.axis === 1) it.y = s.y + proj;
            if (drag.axis === 2) it.z2 = s.z2 + proj;
          } else if (st.s.kind === 'door') {
            if (drag.axis === 0) it.w = Math.max(0.5, s.w + proj);
            if (drag.axis === 1) it.h = Math.max(1, s.h + proj);
          }
        }
      });
      rebuild();
    }
  });

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    speed = Math.max(2, Math.min(48, speed * (e.deltaY < 0 ? 1.18 : 0.85)));
  }, { passive: false });

  addEventListener('keydown', (e) => {
    const k = e.key.toLowerCase();
    keys[k] = true;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && k === 'z' && e.shiftKey) { e.preventDefault(); redo(); return; }
    if (mod && k === 'z') { e.preventDefault(); undo(); return; }
    if (mod && k === 'y') { e.preventDefault(); redo(); return; }
    if (mod && k === 'a') { e.preventDefault(); selectAll(); return; }
    if (mod && k === 'd') { e.preventDefault(); duplicateSel(); return; }
    if (k === 'delete') deleteSel();
    if (k === '1') setTool('move');
    if (k === '2') setTool('resize');
    if (k === '3') setTool('rotate');
    if (k === 'escape') hideMenu();
    const step = e.shiftKey ? 1 : 0.25;
    if (k === 'arrowleft') { e.preventDefault(); nudge(-step, 0, 0); }
    if (k === 'arrowright') { e.preventDefault(); nudge(step, 0, 0); }
    if (k === 'arrowup') { e.preventDefault(); nudge(0, e.altKey ? step : 0, e.altKey ? 0 : -step); }
    if (k === 'arrowdown') { e.preventDefault(); nudge(0, e.altKey ? -step : 0, e.altKey ? 0 : step); }
    if ([' ', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) e.preventDefault();
  });
  addEventListener('keyup', (e) => { keys[e.key.toLowerCase()] = false; });
  addEventListener('mousedown', (e) => {
    const menu = document.getElementById('ctxmenu');
    if (menu && !menu.contains(e.target)) hideMenu();
  });

  document.querySelectorAll('[data-add]').forEach((b) => {
    b.addEventListener('click', () => {
      const what = b.getAttribute('data-add');
      const p = focusPoint(5);
      if (what === 'box') addBoxAt(p);
      else if (what === 'door') addDoorAt(p);
      else addWaterAt(p);
    });
  });
  document.querySelectorAll('[data-tool]').forEach((b) => {
    b.addEventListener('click', () => setTool(b.getAttribute('data-tool')));
  });
  document.getElementById('btnDel').addEventListener('click', deleteSel);
  document.getElementById('btnDup').addEventListener('click', duplicateSel);
  document.getElementById('btnSave').addEventListener('click', saveToGame);
  document.getElementById('btnExport').addEventListener('click', exportJson);
  document.getElementById('btnImport').addEventListener('click', () => {
    document.getElementById('file').click();
  });
  document.getElementById('file').addEventListener('change', (e) => {
    if (e.target.files[0]) importJson(e.target.files[0]);
  });
  document.getElementById('btnTest').addEventListener('click', () => {
    saveToGame();
    setTimeout(() => window.open('index.html?map=1', '_blank'), 250);
  });
  document.getElementById('btnGrid').addEventListener('click', () => {
    gridGroup.visible = !gridGroup.visible;
  });
  document.getElementById('btnFog').addEventListener('click', toggleFog);
  document.getElementById('btnUndo').addEventListener('click', undo);
  document.getElementById('mapName').addEventListener('change', (e) => {
    map.name = e.target.value;
  });

  setTool('move');
}

/* ------------------------------------------------------------------- loop */
function frame() {
  const dt = 0.016;
  const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
  const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw);
  const fwd = [-cp * sy, sp, -cp * cy];
  const right = [cy, 0, -sy];
  const sp2 = speed * dt;
  if (keys.w) { cam.x += fwd[0] * sp2; cam.y += fwd[1] * sp2; cam.z += fwd[2] * sp2; }
  if (keys.s) { cam.x -= fwd[0] * sp2; cam.y -= fwd[1] * sp2; cam.z -= fwd[2] * sp2; }
  if (keys.a) { cam.x -= right[0] * sp2; cam.z -= right[2] * sp2; }
  if (keys.d) { cam.x += right[0] * sp2; cam.z += right[2] * sp2; }
  if (keys.e) cam.y += sp2;
  if (keys.q) cam.y -= sp2;
  updateGizmo();
  renderer.render(scene, cam);
  requestAnimationFrame(frame);
}

function init() {
  const canvas = document.getElementById('gl');
  if (!renderer.init(canvas)) {
    document.body.textContent = 'no webgl';
    return;
  }
  Eng.makeTextures();
  buildGrid();
  buildGizmo();
  rebuild();
  hook();
  frame();
}

init();
