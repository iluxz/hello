// hello — a white room, a table, a chair, and a door with absolutely no
// sense of restraint. this file is the world; the machine lives in engine.js.
// first person: wasd + mouse (pointer lock).

const { scene, player, physics, input, audio } = Eng;

/* ------------------------------------------------------------------- world */
const ROOM = { w: 9, h: 3.2, d: 9 };
const DOOR = { x: 0, z: -4.5, w: 1.24, h: 2.2 };

// doors: each one is a hinge with panels and a knob that ride along, two
// states of solid, and a spot on the floor where it notices you. it opens a
// quarter turn. that is the entire event. no fanfare.
const doors = [];
let mainDoor = null;          // the door you came through
let panelL = null, panelR = null;
let waterSurfs = [];          // every pool's surface — they breathe

// papers: the note on the table, every sign that ever taught you anything.
// they take over the screen until you put them down.
let noteOpen = false;
const NOTE = { x: 0.5, z: -0.25 };

function showPaper(html) {
  noteOpen = true;
  document.getElementById('notePaper').innerHTML = html;
  document.getElementById('note').style.display = 'flex';
}

function closeNote() {
  noteOpen = false;
  document.getElementById('note').style.display = 'none';
}

/* --------------------------------------------------------- crouch latching */
// ctrl taps latch the crouch: tap once and stay low, walk with plain wasd,
// tap again to stand. nobody should ever hold ctrl while walking — ctrl+w
// closes tabs and chrome will not let a page stop it. the beforeunload guard
// below is the one thing that does.
let ctrlDownAt = 0, ctrlMoved = false;

function holdCrouchKeys() {
  addEventListener('keydown', (e) => {
    const k = e.key.toLowerCase();
    if (k === 'control') {
      ctrlDownAt = performance.now();
      ctrlMoved = false;
      // while ctrl is down, closing the tab asks first. this is the only
      // thing on the web that survives ctrl+w.
      window.onbeforeunload = (ev) => { ev.preventDefault(); return true; };
    }
    if (['w', 'a', 's', 'd', ' '].includes(k) && input.keys.control) ctrlMoved = true;
  });
  addEventListener('keyup', (e) => {
    if (e.key.toLowerCase() !== 'control') return;
    window.onbeforeunload = null;
    if (!ctrlMoved && performance.now() - ctrlDownAt < 700) {
      player.crouchLatch = !player.crouchLatch;
    }
  });
}

/* ------------------------------------------------------------- interaction */
// everything that answers to e lives here: the chair, the note, signs,
// keycards, doors that want something from you.
const interactables = [];
function addInteract(o) { interactables.push(o); }
let hasCard = false;

// the keyboard lock keeps the browser from eating ctrl chords. crouching
// forward is ctrl+w, and ctrl+w closes tabs — game-streaming sites use this
// api for exactly that reason.
function armKeyboardLock() {
  if (navigator.keyboard && navigator.keyboard.lock) {
    navigator.keyboard.lock().catch(() => {});
  }
}

/* ------------------------------------------------------------------- menu */
// the building can wait. opens on startup and on escape.
const MENU_ITEMS = ['begin', 'restart', 'options', 'credits', 'quit'];
const MENU_PANELS = {
  begin: '<p class="menu-hint">wasd &mdash; move<br>space &mdash; jump / rise<br>ctrl &mdash; crouch (tap it)<br>shift &mdash; sink<br>e &mdash; interact<br>m &mdash; mute<br>esc &mdash; this menu</p><p class="menu-dim">click the room to look around.</p>',
  restart: '<p>the building returns to its first edition.</p><p class="menu-dim">nothing you saw will remember you.</p>',
  options: '<button class="menu-toggle" id="soundToggle">sound: on</button>',
  credits: '<p>hello &mdash; a white room, a table, a chair.</p><p class="menu-dim">a game by lux, built with opencode.<br>ambience: the whiterooms.<br>the sea: scourge of the sea, calamity mod ost.<br>foley: bigsoundbank, cc0.<br>everything else is generated the moment it is needed.</p>',
  quit: '<p>you can close the tab.</p><p class="menu-dim">that is the only door that does not open.</p>',
};

let menuOpen = true;
let menuSel = 0;

function showMenuPanel(act) {
  const el = document.getElementById('menuPanel');
  el.innerHTML = MENU_PANELS[act] || '';
  const toggle = document.getElementById('soundToggle');
  if (toggle) {
    toggle.textContent = 'sound: ' + (Eng.audio.muted ? 'off' : 'on');
    toggle.addEventListener('click', () => {
      Eng.audio.setMuted(!Eng.audio.muted);
      toggle.textContent = 'sound: ' + (Eng.audio.muted ? 'off' : 'on');
    });
  }
}

function updateWhere() {
  const where = customName ? customName
    : expanded ? 'the hall'
    : sit.state !== 'none' ? 'the second edition'
    : 'the first edition';
  document.getElementById('menuWhere').textContent = where;
}

function selectMenu(i) {
  menuSel = (i + MENU_ITEMS.length) % MENU_ITEMS.length;
  const items = document.querySelectorAll('.menu-item');
  items.forEach((el, j) => el.classList.toggle('selected', j === menuSel));
  showMenuPanel(MENU_ITEMS[menuSel]);
}

function openMenu() {
  menuOpen = true;
  document.getElementById('menu').style.display = 'flex';
  if (document.exitPointerLock) document.exitPointerLock();
  updateWhere();
  selectMenu(menuSel);
}

function closeMenu() {
  menuOpen = false;
  document.getElementById('menu').style.display = 'none';
}

function menuAct(act) {
  if (act === 'begin') {
    closeMenu();
    // the first click is how you commit to being here
    audio.gesture();
    if (!audio.musicEl) audio.playMusic('assets/ambience.mp3', 0.32);
    if (!audio.waterEl) audio.playWater('assets/water.mp3', 0);
  } else if (act === 'restart') {
    location.reload();
  } else {
    // options, credits, quit: the panel is the point
    selectMenu(MENU_ITEMS.indexOf(act));
  }
}

let expanded = false;         // the room has expanded into the hall
let wallPanelShift = 0;       // how far the back wall panels have slid apart

function makeDoor(o) {
  const node = new Eng.Node({ x: o.hx, z: o.hz, ry: o.baseRy, zone: o.zone });
  scene.root.add(node);
  const wood = [0.32, 0.24, 0.19];
  const k = o.knobSide;
  const part = (w, h, d, x, y, z, color, r) => {
    node.add(new Eng.Node({
      x, y, z, color, zone: o.zone, tex: 'wood',
      mesh: Eng.renderer.upload(Eng.geo.bevelBoxGeo(w, h, d, r, [x, y, z])),
    }));
  };
  part(o.w, o.h, 0.09, o.w / 2, o.h / 2, 0, wood, 0.025);
  // two raised panels — a door with joinery, not a plank
  const pw = o.w * 0.63, ph = o.h * 0.33;
  part(pw, ph, 0.03, o.w / 2, o.h * 0.72, 0.055 * k, [0.355, 0.27, 0.21], 0.02);
  part(pw, ph, 0.03, o.w / 2, o.h * 0.28, 0.055 * k, [0.355, 0.27, 0.21], 0.02);
  // the knob: a backplate and a round handle
  part(0.07, 0.16, 0.025, o.w * 0.87, o.h / 2, 0.058 * k, [0.72, 0.65, 0.44], 0.012);
  node.add(new Eng.Node({
    x: o.w * 0.87, y: o.h / 2, z: 0.115 * k, zone: o.zone,
    mesh: Eng.renderer.upload(Eng.geo.sphereGeo(0.052)),
    color: [0.78, 0.71, 0.48],
  }));
  const d = {
    node,
    shutRy: o.baseRy,
    openRy: o.baseRy + o.openSwing,
    open: false, wasOpen: false, angle: o.baseRy,
    shutSolid: o.shutSolid,
    openSolid: o.openSolid,
    nearX: o.nearX, nearZ: o.nearZ,
    manual: !!o.manual,   // some doors wait for an e, not a footstep
  };
  doors.push(d);
  return d;
}

function updateDoors(dt) {
  for (const d of doors) {
    // the door speaks when its state changes, then eases toward it
    if (d.open !== d.wasOpen) {
      sfxDoor(d.open);
      d.wasOpen = d.open;
    }
    d.angle = Eng.tween.damp(d.angle, d.open ? d.openRy : d.shutRy, dt * 2.2);
    d.node.ry = d.angle;
    d.shutSolid.on = !d.open;
    d.openSolid.on = d.open;
  }
  // the sliding panels live in the scene graph now — they just have places to be
  if (panelL) {
    panelL.x = -(2.25 + wallPanelShift);
    panelR.x = (2.25 + wallPanelShift);
  }
}

// the chair sequence: sit -> the door shuts -> the room expands into the hall
const sit = Eng.fsm('none', {
  seating(dt, t) {
    const k = Math.min(1, dt * 4);
    player.x = Eng.tween.damp(player.x, 0, k);
    player.z = Eng.tween.damp(player.z, -7.82, k);
    player.y = Eng.tween.damp(player.y, 1.28, k);
    player.yaw = Eng.tween.damp(player.yaw, 0, k);
    player.pitch = Eng.tween.damp(player.pitch, -0.02, k);
    player.jumpY = 0; player.vy = 0;
    if (t > 1.3) return 'closing';
  },
  closing(dt, t) {
    // behind you, offscreen: the door shuts
    if (mainDoor.open) mainDoor.open = false;
    if (t > 1) {
      scene.show('hall');      // the rest of the building appears
      sfxPanels();             // and you hear every kilogram of it
      return 'expanding';
    }
  },
  expanding(dt, t) {
    // in front of you: the room opens up and the building reveals itself
    wallPanelShift = Eng.tween.easeOutCubic(Math.min(1, t / 2.6)) * 11;
    player.pitch = Eng.tween.damp(player.pitch, 0.06, dt * 1.2);
    if (t > 3.2) {
      expanded = true;
      player.y = 1.65;         // stand up. the building awaits.
      return 'done';
    }
  },
});

function startSit() {
  if (sit.state !== 'none') return;
  sit.go('seating');
  player.vx = 0; player.vz = 0;
  sfxSit();
}

function openDoor() {
  if (!mainDoor.open) mainDoor.open = true;
}

/* ---------------------------------------------------------------- collision */
// one place where the world is solid. h is the top of each slab — low slabs
// double as standable furniture.
const solids = { doorShut: null, doorOpen: null };

// the ground is not always at zero — pools happen
const floorRegions = [];
physics.floorAt = (x, z) => {
  for (const r of floorRegions) {
    if (x > r.x1 && x < r.x2 && z > r.z1 && z < r.z2) return r.y;
  }
  return 0;
};

function buildSolids() {
  const add = (x1, x2, z1, z2, h) => physics.add(x1, x2, z1, z2, h);
  // room side walls. the boundary clamp stops covering these once the hall
  // expands — that is how people were phasing through walls.
  add(-4.62, -4.38, -13.65, 4.5, 3.2);
  add(4.38, 4.62, -13.65, 4.5, 3.2);
  // the shared wall — solid, full height, except where the door is
  add(-4.5, -0.62, -4.62, -4.38, 3.2);
  add(0.62, 4.5, -4.62, -4.38, 3.2);
  // furniture — standable
  add(-0.95, 0.95, -1.05, 0.25, 0.83);   // table (room 1)
  add(-0.32, 0.32, 0.85, 1.5, 0.5);      // chair (room 1)
  add(-0.95, 0.95, -10.05, -8.75, 0.83); // table (room 2)
  add(-0.32, 0.32, -8.1, -7.5, 0.5);     // chair (room 2) — the chair
  // the hall's furniture (unreachable until the room expands). the left room
  // is water now, and the right room is the tutorial — only the middle room
  // still keeps a table.
  add(-0.95, 0.95, -19.05, -17.75, 0.83);
  add(-0.32, 0.32, -17.1, -16.5, 0.5);
  // the hall's room dividers (doorways left open, obviously) — they stop at
  // the panel line, before room 2
  add(-3.62, -3.38, -24.1, -17.15, 3.2);
  add(-3.62, -3.38, -15.85, -13.45, 3.2);
  add(3.38, 3.62, -24.1, -17.15, 3.2);
  add(3.38, 3.62, -15.85, -13.45, 3.2);
  // the hall's front wall, at the panel line, beside the room-2 opening
  add(-10.5, -3.5, -13.7, -13.45, 3.2);
  add(3.5, 10.5, -13.7, -13.45, 3.2);
  // shut = the doorway is sealed. open = the door stands at 90 degrees.
  solids.doorShut = add(-0.62, 0.62, -4.62, -4.38, 3.2);
  solids.doorOpen = add(-0.75, -0.49, -5.85, -4.35, 3.2);
  solids.doorOpen.on = false;
  // the hall's two doors: sealed when shut, lying in the side room when open
  solids.hallShutL = add(-3.62, -3.38, -17.2, -15.8, 3.2);
  solids.hallOpenL = add(-4.95, -3.45, -17.35, -17.05, 3.2);
  solids.hallShutR = add(3.38, 3.62, -17.2, -15.8, 3.2);
  solids.hallOpenR = add(3.45, 4.95, -17.35, -17.05, 3.2);
  solids.hallOpenL.on = false;
  solids.hallOpenR.on = false;
  // the pool: a rectangle of water at deck height, over a floor that drops
  // away. fall in and the building goes quiet and blue.
  physics.water(-10.35, -5.85, -23.9, -13.6, -0.1);
  floorRegions.push({ x1: -10.35, x2: -5.85, z1: -23.9, z2: -13.6, y: -1.9 });
}

// room bounds. the rooms are 9 wide — the hall is 21, but only past the
// panel line. one big rectangle here is how people walked around room 2
// into open void and "through walls".
let customBounds = null;      // the editor's worlds bring their own edges
function bounds(nx, nz) {
  const lim = player.lim;
  const boundZmin = expanded ? -24 : -13.5;
  nz = Math.max(boundZmin + lim, Math.min(ROOM.d / 2 - lim, nz));
  const boundX = (expanded && nz < -13.5) ? 10.5 : ROOM.w / 2;
  nx = Math.max(-boundX + lim, Math.min(boundX - lim, nx));
  return [nx, nz];
}

/* -------------------------------------------------------------- custom maps */
// the editor's worlds: same engine, different dreams. loaded with ?map=1
// from assets/map.json — every mechanic works here too.
let customName = null;

function doorSolids(x, z, ry, w, swing) {
  // the slab's footprint when shut and when open, as blockers
  const t = 0.24;
  const rect = (ang) => {
    const c = Math.cos(ang), s = -Math.sin(ang);
    const x1 = Math.min(x, x + c * w) - t, x2 = Math.max(x, x + c * w) + t;
    const z1 = Math.min(z, z + s * w) - t, z2 = Math.max(z, z + s * w) + t;
    return physics.add(x1, x2, z1, z2, 3.2);
  };
  return { shut: rect(ry), open: rect(ry + swing) };
}

function buildCustomMap(data) {
  customName = data.name || 'untitled';
  let minX = -12, maxX = 12, minZ = -12, maxZ = 12;

  for (const b of (data.boxes || [])) {
    const n = scene.box(b.w, b.h, b.d, b.x, b.y, b.z, b.color || [0.92, 0.91, 0.89],
      b.zone ? b.zone : null, b.tex || null, b.r == null ? 0.02 : b.r);
    const ry = (b.ry || 0) * Math.PI / 180;
    if (ry) n.ry = ry;
    if (b.solid) {
      // collision follows the rotation honestly: exact at 90 degrees,
      // the snug bounding box in between
      const c = Math.abs(Math.cos(ry)), s = Math.abs(Math.sin(ry));
      const fw = b.w * c + b.d * s, fd = b.w * s + b.d * c;
      physics.add(b.x - fw / 2, b.x + fw / 2, b.z - fd / 2, b.z + fd / 2,
        b.top == null ? b.y + b.h / 2 : b.top);
    }
    minX = Math.min(minX, b.x - b.w / 2); maxX = Math.max(maxX, b.x + b.w / 2);
    minZ = Math.min(minZ, b.z - b.d / 2); maxZ = Math.max(maxZ, b.z + b.d / 2);
  }

  for (const d of (data.doors || [])) {
    const ry = (d.ry || 0) * Math.PI / 180;
    const swing = (d.swing || 90) * Math.PI / 180;
    const w = d.w || 1.24;
    const s = doorSolids(d.x, d.z, ry, w, swing);
    s.open.on = false;
    const c = Math.cos(ry), sn = -Math.sin(ry);
    makeDoor({
      hx: d.x, hz: d.z, baseRy: ry, openSwing: swing,
      w, h: d.h || 2.2, knobSide: 1,
      shutSolid: s.shut, openSolid: s.open,
      nearX: d.x + c * w / 2, nearZ: d.z + sn * w / 2,
    });
    minX = Math.min(minX, d.x - w); maxX = Math.max(maxX, d.x + w);
    minZ = Math.min(minZ, d.z - w); maxZ = Math.max(maxZ, d.z + w);
  }

  for (const w of (data.water || [])) {
    const y = w.y == null ? -0.1 : w.y;
    physics.water(w.x1, w.x2, w.z1, w.z2, y);
    if (w.floor != null) {
      floorRegions.push({ x1: w.x1, x2: w.x2, z1: w.z1, z2: w.z2, y: w.floor });
    }
    const surf = scene.box(w.x2 - w.x1, 0.06, w.z2 - w.z1, (w.x1 + w.x2) / 2, y, (w.z1 + w.z2) / 2, [1, 1, 1]);
    surf.mat = 'water';
    surf.baseY = y;
    surf.phase = Math.random() * 6;
    waterSurfs.push(surf);
  }

  // the world is only as big as what the map makes of it
  customBounds = (nx, nz) => {
    const lim = player.lim;
    nx = Math.max(minX + lim, Math.min(maxX - lim, nx));
    nz = Math.max(minZ + lim, Math.min(maxZ - lim, nz));
    return [nx, nz];
  };

  // where you begin
  const sp = data.spawn || {};
  player.x = sp.x == null ? 0 : sp.x;
  player.z = sp.z == null ? 3 : sp.z;
  player.jumpY = (sp.y == null ? 0 : sp.y - player.eyeHeight);
  player.y = sp.y == null ? 1.65 : sp.y;
  player.yaw = (sp.yaw || 0) * Math.PI / 180;
  updateWhere();
}

/* -------------------------------------------------------------- the scenery */
/* ----------------------------------------------------------- the tutorial */
// what used to be the hall's right room now teaches the four things every
// room will ever ask of you: interacting, crouching, backtracking, and doors
// that want a keycard. this is haydee mode now.

function buildTutorial() {
  const wallC = [0.95, 0.945, 0.93];
  const woodDark = [0.42, 0.27, 0.15];

  // a sign is a board on a post that opens a paper when read
  const sign = (x, z, ry, html) => {
    const board = scene.box(0.95, 0.62, 0.07, x, 1.42, z, [0.93, 0.91, 0.86], 'hall', 'wall', 0.012);
    board.ry = ry;
    const post = scene.box(0.09, 1.15, 0.09, x, 0.575, z, woodDark, 'hall', 'woodDark', 0.015);
    post.ry = ry;
    physics.add(x - 0.3, x + 0.3, z - 0.3, z + 0.3, 1.1);
    addInteract({
      x, z, r: 2.2,
      prompt: 'press e to read the sign',
      action: () => showPaper('<div class="ptext">' + html + '</div>'),
    });
  };

  // the wall across the room, with one low gap. crouching is the price.
  scene.box(0.15, 3.2, 2.1, 5.8, 1.6, -14.55, wallC, 'hall', 'wall');    // z -13.5..-15.6
  scene.box(0.15, 3.2, 6.7, 5.8, 1.6, -20.75, wallC, 'hall', 'wall');    // z -17.4..-24.1
  scene.box(0.15, 1.9, 1.9, 5.8, 2.25, -16.5, wallC, 'hall', 'wall');    // the lintel over the gap
  physics.add(5.72, 5.88, -13.6, -15.6, 3.2);
  physics.add(5.72, 5.88, -17.4, -24.15, 3.2);
  physics.add(5.72, 5.88, -15.6, -17.4, 3.2, 1.3);                       // crawl under this

  // the keycard: hidden in the corner where the wall gap cannot see it. a
  // real card — stripe, chip, and a secret it keeps for the alcove.
  scene.box(0.7, 0.55, 0.7, 5.15, 0.275, -23.45, woodDark, 'hall', 'woodDark', 0.02);
  physics.add(4.75, 5.55, -23.85, -23.05, 0.55);
  const cardNode = new Eng.Node({ x: 5.15, y: 0.585, z: -23.45, ry: 0.7, rx: -0.14, zone: 'hall' });
  scene.root.add(cardNode);
  cardNode.add(new Eng.Node({
    color: [0.92, 0.93, 0.9], zone: 'hall',
    mesh: Eng.renderer.upload(Eng.geo.bevelBoxGeo(0.36, 0.018, 0.54, 0.006, [0, 0, 0])),
  }));
  cardNode.add(new Eng.Node({
    x: 0, y: 0.016, z: -0.17, color: [0.15, 0.17, 0.2], zone: 'hall',
    mesh: Eng.renderer.upload(Eng.geo.bevelBoxGeo(0.32, 0.012, 0.1, 0.004, [0, 0, 0])),
  }));
  cardNode.add(new Eng.Node({
    x: 0, y: 0.017, z: 0.12, color: [0.82, 0.72, 0.42], zone: 'hall',
    mesh: Eng.renderer.upload(Eng.geo.bevelBoxGeo(0.13, 0.014, 0.11, 0.004, [0, 0, 0])),
  }));
  addInteract({
    x: 5.15, z: -23.45, r: 1.6,
    when: () => !hasCard,
    prompt: 'press e to take the keycard',
    action: () => {
      hasCard = true;
      cardNode.visible = false;
      audio.playSample('door-close', { gain: 0.35, rate: 1.75 });
    },
  });

  // the alcove behind the locked door — a small room whose treasure is a sign
  scene.box(0.15, 3.2, 2.75, 8, 1.6, -22.75, wallC, 'hall', 'wall');     // x = 8
  scene.box(0.68, 3.2, 0.15, 8.34, 1.6, -21.5, wallC, 'hall', 'wall');   // left of the doorway
  scene.box(0.58, 3.2, 0.15, 10.21, 1.6, -21.5, wallC, 'hall', 'wall');  // right of the doorway
  scene.box(1.24, 1.0, 0.15, 9.3, 2.7, -21.5, wallC, 'hall', 'wall');    // lintel over it
  physics.add(7.92, 8.08, -21.4, -24.15, 3.2);
  physics.add(7.9, 8.68, -21.58, -21.42, 3.2);
  physics.add(9.92, 10.55, -21.58, -21.42, 3.2);
  physics.add(8.6, 10.0, -21.58, -21.42, 3.2, 2.2);                      // doorway lintel

  // the door, and the grate that is the actual lock. the door just sits
  // behind the bars looking innocent.
  const ds = doorSolids(8.68, -21.5, 0, 1.24, Math.PI / 2);
  ds.open.on = false;
  const tutorialDoor = makeDoor({
    hx: 8.68, hz: -21.5, baseRy: 0, openSwing: Math.PI / 2,
    w: 1.24, h: 2.2, knobSide: 1, zone: 'hall', manual: true,
    shutSolid: ds.shut, openSolid: ds.open,
    nearX: 9.3, nearZ: -21.5,
  });
  const grate = [];
  for (let i = 0; i < 6; i++) {
    grate.push(scene.box(0.075, 2.15, 0.075, 8.78 + i * 0.22, 1.075, -21.38, [0.33, 0.34, 0.37], 'hall', null, 0.015));
  }
  grate.push(scene.box(1.28, 0.1, 0.1, 9.3, 0.5, -21.38, [0.33, 0.34, 0.37], 'hall', null, 0.015));
  grate.push(scene.box(1.28, 0.1, 0.1, 9.3, 1.95, -21.38, [0.33, 0.34, 0.37], 'hall', null, 0.015));
  const grateSolid = physics.add(8.6, 10.0, -21.62, -21.32, 3.2);
  let grateAlive = true;
  addInteract({
    x: 9.3, z: -21.15, r: 2.4,
    when: () => grateAlive,
    prompt: () => (hasCard
      ? 'press e to use the keycard on the grate'
      : 'a grate. the keycard is hidden in the entrance room.'),
    action: () => {
      if (!hasCard) return;
      grateAlive = false;
      for (const g of grate) scene.remove(g);
      grateSolid.on = false;
      tutorialDoor.manual = false;   // the door opens itself now, like doors do
      sfxGrate();
    },
  });

  // the four lessons, written down where you cannot miss them
  sign(5.1, -14.9, Math.PI / 2,
    '<p>you pressed e to read this. that is <b>interacting</b>. it is most of the job.</p>' +
    '<p>the gap in this wall is low. tap <b>ctrl</b> to crouch and stay low (tap again to stand), or hold <b>c</b>.</p>' +
    '<p>there is a keycard hidden in this room. find it before you leave.</p>');
  sign(7.3, -20.7, 0,
    '<p>a grate. locked.</p>' +
    '<p>the keycard is behind you. back at the entrance room, where the first sign was. ' +
    'going back the way you came is called <b>backtracking</b>. it is most of this job too.</p>');
  sign(9.3, -23.1, 0,
    '<p>you made it. a small room with a sign in it. the reward is the sign.</p>' +
    '<p>you can interact. crouch. backtrack. open doors with keycards.</p>' +
    '<p>that is everything. hello.</p>');
}

function buildScene() {
  const wall = [0.95, 0.945, 0.93];
  const floorC = [0.895, 0.885, 0.865];
  const ceil = [0.985, 0.98, 0.975];
  const wood = [0.5, 0.33, 0.19];
  const woodDark = [0.42, 0.27, 0.15];

  const roomShell = (cz, zone) => {
    // floors/ceiling reach slightly past the walls so the corners are solid,
    // but the walls themselves end exactly where they should.
    scene.box(ROOM.w + 0.1, 0.1, ROOM.d + 0.1, 0, -0.05, cz, floorC, zone, 'floor');
    scene.box(ROOM.w + 0.1, 0.1, ROOM.d + 0.1, 0, ROOM.h + 0.05, cz, ceil, zone, 'ceiling');
    scene.box(0.1, ROOM.h, ROOM.d, -ROOM.w / 2, ROOM.h / 2, cz, wall, zone, 'wall');
    scene.box(0.1, ROOM.h, ROOM.d, ROOM.w / 2, ROOM.h / 2, cz, wall, zone, 'wall');
  };
  roomShell(0, 1);      // room 1 — first edition
  roomShell(-9, 2);     // room 2 — second edition

  // room 1's front wall (room 2's front is the shared wall)
  scene.box(ROOM.w + 0.1, ROOM.h, 0.1, 0, ROOM.h / 2, 4.55, wall, 1, 'wall');

  // the shared wall has a hole where the door lives
  scene.box(3.93, ROOM.h, 0.1, -2.585, ROOM.h / 2, DOOR.z, wall, 2, 'wall');
  scene.box(3.93, ROOM.h, 0.1, 2.585, ROOM.h / 2, DOOR.z, wall, 2, 'wall');
  scene.box(1.34, ROOM.h - DOOR.h, 0.1, 0, DOOR.h + (ROOM.h - DOOR.h) / 2, DOOR.z, wall, 2, 'wall');

  // room 2's back wall = two panels that slide apart when the room expands
  panelL = scene.box(4.55, ROOM.h, 0.1, -2.25, ROOM.h / 2, -13.5, wall, null, 'wall');
  panelR = scene.box(4.55, ROOM.h, 0.1, 2.25, ROOM.h / 2, -13.5, wall, null, 'wall');

  // the door: a hinge, and everything in its frame rides along.
  mainDoor = makeDoor({
    hx: -DOOR.w / 2, hz: DOOR.z, baseRy: 0, openSwing: Math.PI / 2,
    w: DOOR.w, h: DOOR.h, knobSide: 1,
    shutSolid: solids.doorShut, openSolid: solids.doorOpen,
    nearX: DOOR.x, nearZ: DOOR.z + 1.2,
  });

  // the door's casing — proud of the wall on both sides. the jamb (the raw
  // edge of the hole) stays visible between it and the door, which is exactly
  // how real frames keep the swing clear.
  const casing = (z) => {
    const trim = [0.88, 0.87, 0.85];
    scene.box(0.1, 2.21, 0.1, -0.72, 1.105, z, trim, 2, 'wall', 0.018);
    scene.box(0.1, 2.21, 0.1, 0.72, 1.105, z, trim, 2, 'wall', 0.018);
    scene.box(1.54, 0.14, 0.1, 0, 2.28, z, trim, 2, 'wall', 0.018);
  };
  casing(-4.42);
  casing(-4.58);

  // the hall's two doors, in the dividers' doorways. each hangs on the far
  // jamb and swings away into its side room, out of the middle's way.
  makeDoor({
    hx: -3.5, hz: -17.2, baseRy: -Math.PI / 2, openSwing: -Math.PI / 2,
    w: 1.4, h: 2.2, knobSide: -1, zone: 'hall',
    shutSolid: solids.hallShutL, openSolid: solids.hallOpenL,
    nearX: -3.2, nearZ: -16.5,
  });
  makeDoor({
    hx: 3.5, hz: -17.2, baseRy: -Math.PI / 2, openSwing: Math.PI / 2,
    w: 1.4, h: 2.2, knobSide: 1, zone: 'hall',
    shutSolid: solids.hallShutR, openSolid: solids.hallOpenR,
    nearX: 3.2, nearZ: -16.5,
  });

  // furniture, three times. beveled tops, tapered legs, apron rails —
  // these were designed, not extruded.
  const furnishing = (cx, cz, zone) => {
    const tz = cz - 0.4;
    // the table
    scene.box(1.9, 0.09, 1.05, cx, 0.78, tz, wood, zone, 'wood', 0.035);
    const leg = (ox, oz) => scene.frustum(0.11, 0.11, 0.075, 0.075, 0.74, cx + ox, 0.37, tz + oz, woodDark, zone, 'woodDark');
    leg(-0.82, -0.39); leg(0.82, -0.39); leg(-0.82, 0.39); leg(0.82, 0.39);
    // apron rails tucked under the top
    scene.box(1.55, 0.1, 0.055, cx, 0.685, tz - 0.39, woodDark, zone, 'woodDark', 0.018);
    scene.box(1.55, 0.1, 0.055, cx, 0.685, tz + 0.39, woodDark, zone, 'woodDark', 0.018);
    scene.box(0.055, 0.1, 0.72, cx - 0.82, 0.685, tz, woodDark, zone, 'woodDark', 0.018);
    scene.box(0.055, 0.1, 0.72, cx + 0.82, 0.685, tz, woodDark, zone, 'woodDark', 0.018);
    // the chair
    const chz = cz + 1.18;
    scene.box(0.52, 0.075, 0.5, cx, 0.455, chz, wood, zone, 'wood', 0.028);
    const cleg = (ox, oz) => scene.frustum(0.065, 0.065, 0.045, 0.045, 0.43, cx + ox, 0.215, chz + oz, woodDark, zone, 'woodDark');
    cleg(-0.195, -0.185); cleg(0.195, -0.185); cleg(-0.195, 0.185); cleg(0.195, 0.185);
    // the back: two posts and two slats with a gap between them
    scene.box(0.055, 0.62, 0.055, cx - 0.195, 0.78, chz + 0.215, woodDark, zone, 'woodDark', 0.02);
    scene.box(0.055, 0.62, 0.055, cx + 0.195, 0.78, chz + 0.215, woodDark, zone, 'woodDark', 0.02);
    scene.box(0.44, 0.16, 0.04, cx, 0.98, chz + 0.215, wood, zone, 'wood', 0.018);
    scene.box(0.44, 0.11, 0.04, cx, 0.76, chz + 0.215, wood, zone, 'wood', 0.018);
    scene.blob(2.6, 1.7, cx, tz, zone);
    scene.blob(1.05, 1.05, cx, chz, zone);
  };
  furnishing(0, 0, 1);
  furnishing(0, -9, 2);

  // a note on the first table, folded once. from here it shows nothing at all.
  const noteNode = scene.box(0.28, 0.012, 0.2, NOTE.x, 0.831, NOTE.z, [0.97, 0.96, 0.92], 1, null, 0.004);
  noteNode.ry = 0.5;

  // the chair invites you. it knows what it does. (only in its own building.)
  addInteract({
    x: 0, z: -7.82, r: 1.5,
    when: () => !customName && sit.state === 'none' && !expanded,
    prompt: 'press e to sit in the chair',
    action: startSit,
  });
  addInteract({
    x: NOTE.x, z: NOTE.z, r: 1.6,
    prompt: 'press e to look at the note',
    action: () => showPaper('<img src="assets/2-apples.gif" alt="">'),
  });

  // the hall beyond room 2's back wall — hidden until the room expands.
  // it starts exactly at the panel line (z -13.5): room 2 and the hall never
  // share floor, so no wall can ever clip into the other's rooms.
  const HZ = -18.75;
  // the floor is split around the pool: deck strip on the left room's door
  // side, everything else solid
  scene.box(2.2, 0.1, 10.5, -4.6, -0.05, HZ, floorC, 'hall', 'floor');
  scene.box(14.1, 0.1, 10.5, 3.45, -0.05, HZ, floorC, 'hall', 'floor');
  scene.box(21, 0.1, 10.5, 0, ROOM.h + 0.05, HZ, ceil, 'hall', 'ceiling');
  scene.box(0.1, ROOM.h, 10.5, -10.5, ROOM.h / 2, HZ, wall, 'hall', 'wall');
  scene.box(0.1, ROOM.h, 10.5, 10.5, ROOM.h / 2, HZ, wall, 'hall', 'wall');
  scene.box(21, ROOM.h, 0.1, 0, ROOM.h / 2, -24, wall, 'hall', 'wall');
  furnishing(0, HZ, 'hall');
  // the right room is the tutorial now. the table found other work.
  buildTutorial();

  // the pool: where the left room's table used to be. the floor drops away
  // and the water waits at deck height, quiet, until someone falls in.
  const poolC = [0.58, 0.7, 0.78];
  scene.box(4.62, 0.1, 10.42, -8.1, -1.95, HZ, poolC, 'hall', 'pool');          // the bottom
  scene.box(0.12, 2, 10.5, -5.79, -0.95, HZ, poolC, 'hall', 'pool');            // the deck side
  scene.box(0.12, 2, 10.5, -10.41, -0.95, HZ, poolC, 'hall', 'pool');           // the far side
  scene.box(4.62, 2, 0.12, -8.1, -0.95, -23.96, poolC, 'hall', 'pool');         // the deep end
  scene.box(4.62, 2, 0.12, -8.1, -0.95, -13.54, poolC, 'hall', 'pool');         // the shallow end
  // the surface: a living material — ripples, fresnel, sun in pieces
  const surf = scene.box(4.5, 0.06, 10.3, -8.1, -0.1, HZ, [1, 1, 1], 'hall');
  surf.mat = 'water';
  surf.baseY = -0.1;
  surf.phase = 0;
  waterSurfs.push(surf);

  // walls between the hall's rooms, with doorways. everything stops at the
  // panel line (z -13.5) — past that is room 2, and walls belong in the hall.
  for (const px of [-3.5, 3.5]) {
    scene.box(0.1, ROOM.h, 6.85, px, ROOM.h / 2, -20.625, wall, 'hall', 'wall');  // z -24.05..-17.2
    scene.box(0.1, ROOM.h, 2.25, px, ROOM.h / 2, -14.675, wall, 'hall', 'wall');  // z -15.8..-13.55
    scene.box(0.1, ROOM.h - 2.2, 1.5, px, 2.2 + (ROOM.h - 2.2) / 2, -16.5, wall, 'hall', 'wall'); // lintel
  }

  // the hall's front wall — seals the side rooms at the panel line. the only
  // way in is through the sliding panels (middle) or the doorways (sides).
  scene.box(7, ROOM.h, 0.1, -7, ROOM.h / 2, -13.58, wall, 'hall', 'wall');   // x -10.5..-3.5
  scene.box(7, ROOM.h, 0.1, 7, ROOM.h / 2, -13.58, wall, 'hall', 'wall');    // x 3.5..10.5

  scene.hide('hall');   // it is not time yet
}

/* ------------------------------------------------- the skybox is static */
// stick your head out of the room and the world beyond it is television
// static: grain on the eyes, hiss in the ears. come back in and the room
// hums again.
let outside = false;
let noiseImg = null, staticCtx = null;

function initStatic() {
  const c = document.getElementById('static');
  staticCtx = c.getContext('2d');
  noiseImg = staticCtx.createImageData(c.width, c.height);
  audio.initHiss(700);
}

function setOutside(v) {
  if (v === outside) return;
  outside = v;
  document.getElementById('static').style.display = v ? 'block' : 'none';
  mix();
}

// under the surface the world is blue and slow. above it, even while
// swimming, everything is normal.
let submerged = false;

function setSubmerged(v) {
  if (v === submerged) return;
  submerged = v;
  document.getElementById('water').style.display = v ? 'block' : 'none';
  audio.setMuffle(v ? 420 : 20000);
}

// who sings where: the sea song owns the water, the hum owns everything
// else. the crossfade is hand-rolled because the sea should arrive slowly.
let mixWet = 0;

function mix() {
  const wet = player.inWater;
  mixWet += ((wet ? 1 : 0) - mixWet) * 0.06;
  audio.setWaterVol(mixWet * 0.6);
  audio.setLevels((1 - mixWet) * (outside ? 0 : 0.32), outside ? 0.3 : 0);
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

/* -------------------------------------------------------------------- sfx */
// the room speaks in real recordings now — real shoes on a real floor, real
// hinges. the synth stays on as a fallback and as texture underneath.

const STEPS = ['step-1', 'step-2', 'step-3', 'step-4', 'step-5', 'step-6', 'step-7', 'step-8'];
const LANDS = ['land-1', 'land-2'];
const SITS = ['sit-1', 'sit-2'];
const CREAKS = ['door-open-1', 'door-open-2', 'door-open-3'];

function loadSounds() {
  STEPS.forEach((n) => audio.loadSample(n, 'assets/sfx/' + n + '.mp3'));
  LANDS.forEach((n) => audio.loadSample(n, 'assets/sfx/' + n + '.mp3'));
  SITS.forEach((n) => audio.loadSample(n, 'assets/sfx/' + n + '.mp3'));
  CREAKS.forEach((n) => audio.loadSample(n, 'assets/sfx/' + n + '.mp3'));
  audio.loadSample('door-close', 'assets/sfx/door-close.mp3');
}

function sfxStep() {
  if (audio.playSample(STEPS, { gain: 0.22 + Math.random() * 0.05, variance: 0.13 })) return;
  audio.sfx.noise({ dur: 0.1, gain: 0.14, type: 'bandpass', freq: 1700 + Math.random() * 700, q: 0.9 });
}

function sfxJump() {
  // the push-off: a quick shoe scuff, plus a breath of air
  audio.playSample(STEPS, { gain: 0.16, rate: 1.3, variance: 0.08 });
  audio.sfx.noise({ dur: 0.26, gain: 0.13, type: 'bandpass', freq: 1100, endFreq: 2200, q: 1.2, attack: 0.02 });
}

function sfxLand(impact) {
  const g = Math.min(1, 0.4 + impact / 18);
  audio.playSample(LANDS, { gain: 0.32 * g, rate: 1.08 - g * 0.18, variance: 0.08 });
  audio.sfx.tone({ freq: 110, endFreq: 85, dur: 0.12, gain: 0.1 * g, type: 'triangle', attack: 0.003 });
}

function sfxDoor(opening) {
  // a quiet interior door: a soft wooden settle, over before you notice.
  if (opening) {
    if (audio.playSample(CREAKS, { gain: 0.3, rate: 1.06, variance: 0.07 })) return;
  } else if (audio.playSample('door-close', { gain: 0.3, rate: 1.02, variance: 0.05 })) {
    return;
  }
  // fallback: a latch tick and a wooden sigh
  audio.sfx.noise({ dur: 0.045, gain: 0.12, type: 'highpass', freq: 2200 });
  audio.sfx.noise({ dur: 0.4, gain: 0.06, type: 'bandpass', freq: opening ? 900 : 760, q: 5, attack: 0.06 });
}

function sfxSit() {
  audio.playSample(SITS, { gain: 0.32, rate: 0.98, variance: 0.06 });
  audio.sfx.tone({ freq: 105, endFreq: 88, dur: 0.18, gain: 0.1, type: 'triangle', attack: 0.005 });
}

function sfxGrate() {
  // a grate pulled aside: inharmonic metal, then the memory of it
  audio.sfx.noise({ dur: 0.32, gain: 0.2, type: 'bandpass', freq: 2400, q: 3 });
  audio.sfx.tone({ freq: 320, dur: 0.5, gain: 0.11, type: 'square' });
  audio.sfx.tone({ freq: 471, dur: 0.42, gain: 0.085, type: 'square' });
  audio.sfx.tone({ freq: 843, dur: 0.3, gain: 0.055, type: 'triangle' });
  audio.sfx.noise({ dur: 0.9, gain: 0.05, type: 'bandpass', freq: 1800, endFreq: 900, q: 2, attack: 0.02, delay: 0.12 });
}

function sfxPanels() {
  // the building rearranges itself. it is a heavy thing.
  audio.sfx.noise({ dur: 2.7, gain: 0.22, type: 'lowpass', freq: 190, endFreq: 95, attack: 0.35 });
  audio.sfx.tone({ freq: 58, endFreq: 48, dur: 2.5, gain: 0.15, type: 'sine', attack: 0.3 });
  audio.sfx.noise({ dur: 1.4, gain: 0.1, type: 'bandpass', freq: 950, endFreq: 480, q: 2, attack: 0.15, delay: 0.25 });
  // and underneath it all, a hinge from somewhere deep in the building
  audio.playSample(CREAKS, { gain: 0.3, rate: 0.55, variance: 0.04, delay: 0.15 });
}

/* ------------------------------------------------------------------- think */
let hintCache = '';
function hintSay(t) {
  if (t === hintCache) return;
  hintCache = t;
  const el = document.getElementById('hintMain');
  if (el) el.textContent = t;
}

function update(dt) {
  if (input.pressed('m') && (audio.musicEl || audio.hissGain)) audio.setMuted(!audio.muted);
  updateDoors(dt);
  for (const ws of waterSurfs) {
    ws.y = ws.baseY + Math.sin(performance.now() / 900 + (ws.phase || 0)) * 0.012;
  }
  setSubmerged(player.submerged);
  mix();

  if (sit.active) {
    sit.update(dt);
    audio.setWind(0);
    setOutside(player.y > 3.2);
    return;
  }

  // the menu owns everything while it is open
  if (menuOpen) {
    if (input.pressed('escape')) closeMenu();
    else if (input.pressed('arrowdown')) selectMenu(menuSel + 1);
    else if (input.pressed('arrowup')) selectMenu(menuSel - 1);
    else if (input.pressed('enter')) menuAct(MENU_ITEMS[menuSel]);
    player.vx = 0; player.vz = 0;
    audio.setWind(0);
    return;
  }

  // the note owns the screen while it is open
  if (noteOpen) {
    if (input.pressed('e') || input.pressed('escape')) closeNote();
    player.vx = 0; player.vz = 0;
    audio.setWind(0);
    hintSay('press e to put the note down');
    return;
  }

  if (input.pressed('escape')) openMenu();

  player.look(input.dx, input.dy);
  player.move(dt, customBounds || bounds);

  // doors open when you get close. some wait for an e instead.
  for (const d of doors) {
    if (!d.manual && !d.open && Math.hypot(player.x - d.nearX, player.z - d.nearZ) < 2.1) d.open = true;
  }

  // whatever answers to e, and wants it most
  let best = null, bestD = Infinity;
  for (const it of interactables) {
    if (it.when && !it.when()) continue;
    const d = Math.hypot(player.x - it.x, player.z - it.z);
    if (d < (it.r || 1.6) && d < bestD) { bestD = d; best = it; }
  }
  const prompt = best ? (typeof best.prompt === 'function' ? best.prompt() : best.prompt) : null;
  hintSay(prompt || 'click to look around');
  if (prompt && input.pressed('e')) best.action();

  // the air around you: silent on the ground, a breath when you fly.
  // water makes its own weather and needs no wind.
  audio.setWind(player.grounded || player.inWater ? 0 : Math.min(0.25, Math.abs(player.vy) / 28 * 0.25));

  // your head is through the ceiling — welcome to the skybox. it is static.
  setOutside(player.y > 3.2);
}

/* -------------------------------------------------------------------- go */
function init() {
  const canvas = document.getElementById('gl');
  if (!Eng.renderer.init(canvas)) { document.body.textContent = 'no webgl'; return; }
  Eng.input.attach(canvas);
  holdCrouchKeys();

  Eng.makeTextures();
  initStatic();
  loadSounds();

  // two buildings live here: the game's own, and whatever the editor saved.
  // ?map=1 asks for the second one, a .mapdat world.
  const wantsMap = location.search.indexOf('map') !== -1;
  const buildDefault = () => { buildSolids(); buildScene(); };
  if (wantsMap) {
    fetch('assets/map.mapdat?t=' + Date.now())
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data && (data.format === 'mapdat' || data.boxes)) buildCustomMap(data);
        else buildDefault();
      })
      .catch(buildDefault);
  } else {
    buildDefault();
  }

  // the body's events become sounds
  player.onStep = sfxStep;
  player.onJump = sfxJump;
  player.onLand = sfxLand;

  canvas.addEventListener('click', () => {
    document.getElementById('hint').classList.add('gone');
    // hold-ctrl crouching means ctrl+w is a loaded gun. the keyboard lock
    // api is what game-streaming sites use to take it away from the browser.
    armKeyboardLock();
    // the room hums. the browser only lets sound start after a click, which
    // is convenient, because the first click is also how you commit to being
    // here.
    audio.gesture();
    if (!audio.musicEl) audio.playMusic('assets/ambience.mp3', 0.32);
    if (!audio.waterEl) audio.playWater('assets/water.mp3', 0);
  });
  // every gesture re-arms the lock and the sound. crouching forward must
  // never eat the tab, and the room must never stay silent.
  addEventListener('keydown', () => { armKeyboardLock(); audio.gesture(); }, { once: true });

  // the menu: hover a thing, click a thing, it happens
  document.querySelectorAll('.menu-item').forEach((el, i) => {
    el.addEventListener('mouseenter', () => selectMenu(i));
    el.addEventListener('click', () => {
      selectMenu(i);
      menuAct(el.getAttribute('data-act'));
    });
  });
  openMenu();

  // Hello, slowly.
  setTimeout(() => {
    document.getElementById('hello').style.color = 'rgba(40, 40, 48, .85)';
  }, 3000);

  Eng.loop.start(update, () => {
    Eng.renderer.render(scene, player);
    if (outside) drawStatic();
  });
}

init();
