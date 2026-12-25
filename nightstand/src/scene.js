// Draws the room and plays back a shake.
import * as THREE from '../vendor/three.module.js';
import { RoundedBoxGeometry } from '../vendor/RoundedBoxGeometry.js';
import { build } from './build.js';
import { KINDS, size, angle, doorway } from './things.js';

const PAINT = { wardrobe: '#2f6f73', narrow: '#3d8486', tallboy: '#c9643f', drawers: '#c9643f', bedside: '#e2b04a', side: '#b98a55', board: '#c79a64', back: '#8f6840', top: '#d2a56c', frame: '#8a5a3a', head: '#a56b43', mattress: '#f4eee3', rail: '#efe6d6', mirror: '#a9cdd2', screen: '#15181b', stand: '#2a2d30', lampbase: '#b5493a', lampstem: '#3a3431', shade: '#ffe3ab', suitcase: '#a8483b', boxes: '#c8a273', picture: '#23424a', lip: '#e9dcc4' };
const SPINES = ['#b5402f', '#e6b450', '#2e6b78', '#efe4cf', '#4e7f5c', '#1f3440', '#d98a5b', '#8f3f55', '#cfd8d3'];
const QUILTS = ['#d9583b', '#3f7f86', '#d9a441'];

export function makeScene(canvas) {
  const gl = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
  gl.shadowMap.enabled = true; gl.shadowMap.type = THREE.PCFShadowMap; gl.toneMapping = THREE.ACESFilmicToneMapping; gl.toneMappingExposure = 1.15;
  const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(30, 1, 0.1, 60), house = new THREE.Group(), stage = new THREE.Group(); scene.add(house); house.add(stage);
  const sky = new THREE.HemisphereLight('#dfe9ff', '#6a4b38', 1.15), moon = new THREE.DirectionalLight('#fff3e0', 2.2); scene.add(sky, moon, moon.target);
  moon.castShadow = true; moon.shadow.mapSize.set(2048, 2048); moon.shadow.bias = -0.0004; moon.shadow.normalBias = 0.02; moon.shadow.radius = 4;
  const bulbs = []; // lamps light the room, and go on doing so from the floor
  const mats = new Map(), mat = (c, o = {}) => { const k = c + JSON.stringify(o); if (!mats.has(k)) mats.set(k, new THREE.MeshStandardMaterial({ color: c, roughness: 0.75, ...o })); return mats.get(k); };
  const geos = new Map(), geo = (w, h, d, r) => { const k = [w, h, d, r].map((v) => v.toFixed(3)).join(); if (!geos.has(k)) geos.set(k, r > 0.001 ? new RoundedBoxGeometry(w, h, d, 2, Math.min(r, w / 2.01, h / 2.01, d / 2.01)) : new THREE.BoxGeometry(w, h, d)); return geos.get(k); };
  const shape = (k, make) => { if (!geos.has(k)) geos.set(k, make()); return geos.get(k); };
  const mesh = (parent, w, h, d, x, y, z, m, r = 0.008) => { const o = new THREE.Mesh(geo(w, h, d, r), m); o.position.set(x, y, z); o.castShadow = o.receiveShadow = true; parent.add(o); return o; };

  /** The visible pieces of one solid part, with the drawers, doors and spines the physics doesn't need. */
  function dress(g, p, b, t) {
    const c = PAINT[b.role] || '#999', M = mat(c), front = b.d / 2;
    if (b.role === 'books') { let x = -b.w / 2, i = b.seed * 5; while (x < b.w / 2 - 0.012) { const w = Math.min(b.w / 2 - x, 0.022 + ((i * 37) % 23) / 900), h = b.h * (0.8 + ((i * 53) % 20) / 100); mesh(g, w - 0.002, h, b.d - ((i * 29) % 5) / 200, x + w / 2, (h - b.h) / 2, 0, mat(SPINES[(i * 7 + b.seed) % SPINES.length]), 0); x += w; i++; } return; }
    if (b.role === 'mirror') { mesh(g, b.w, b.h, b.d, b.x, b.y, b.z, mat('#8a5a3a')); mesh(g, b.w - 0.07, b.h - 0.07, 0.004, b.x, b.y, b.z + front, mat(c, { roughness: 0.08, metalness: 0.7 }), 0); return; }
    if (b.role === 'picture') { mesh(g, b.w, b.h, b.d, 0, 0, 0, mat('#8a5a3a'), 0.004); mesh(g, b.w - 0.03, b.h - 0.03, 0.003, 0, 0, front, mat('#f2e6cf'), 0); mesh(g, b.w - 0.1, b.h - 0.1, 0.004, 0, 0, front + 0.002, mat('#2c5560'), 0); mesh(g, b.w - 0.1, (b.h - 0.1) * 0.38, 0.005, 0, -(b.h - 0.1) * 0.31, front + 0.002, mat('#d98a5b'), 0); const s = new THREE.Mesh(shape('sun' + b.h, () => new THREE.CircleGeometry(b.h * 0.13, 32)), mat('#f6dfa4')); s.position.set(b.w * 0.17, b.h * 0.13, front + 0.008); g.add(s); return; }
    if (b.role === 'shade') { const s = new THREE.Mesh(shape('shade' + b.w + b.h, () => new THREE.CylinderGeometry(b.w * 0.36, b.w * 0.52, b.h, 28, 1, true)), mat(c, { emissive: '#ffcf80', emissiveIntensity: 1.5, side: THREE.DoubleSide })); s.position.set(b.x, b.y, b.z); g.add(s); const l = new THREE.PointLight('#ffc680', 2.2, 5, 1.6); l.position.copy(s.position); g.add(l); bulbs.push(l); return; }
    if (b.role === 'screen') { mesh(g, b.w, b.h, b.d, b.x, b.y, b.z, mat(c, { roughness: 0.3 })); mesh(g, b.w - 0.03, b.h - 0.03, 0.002, b.x, b.y, b.z + front, mat('#24323a', { roughness: 0.12 }), 0); return; }
    if (b.role === 'suitcase') { mesh(g, b.w, b.h, b.d, b.x, b.y, b.z, M, 0.05); for (const q of [-0.28, 0.28]) mesh(g, 0.03, b.h + 0.006, b.d + 0.006, b.x + b.w * q, b.y, b.z, mat('#5d2a24'), 0.05); return; }
    if (b.role === 'boxes') { mesh(g, b.w, b.h, b.d, b.x, b.y, b.z, M, 0.004); mesh(g, b.w + 0.012, 0.05, b.d + 0.012, b.x, b.y + b.h / 2 - 0.02, b.z, mat('#dcb98c'), 0.004); return; }
    if (b.role === 'mattress') { mesh(g, b.w, b.h, b.d, b.x, b.y, b.z, M, 0.06); return; }
    if (b.role === 'frame' && KINDS[t.kind].rails) { mesh(g, b.w, 0.04, b.d, b.x, b.y, b.z, mat('#efe6d6')); return; }
    if (b.role === 'rail') { const along = b.w > b.d, L = along ? b.w : b.d, n = Math.round(L / 0.085); for (const y of [-b.h / 2, b.h / 2 - 0.03]) mesh(g, b.w, 0.035, b.d, b.x, b.y + y, b.z, M); for (let i = 0; i <= n; i++) mesh(g, 0.016, b.h, 0.016, b.x + (along ? (i / n - 0.5) * (L - 0.02) : 0), b.y, b.z + (along ? 0 : (i / n - 0.5) * (L - 0.02)), M, 0.004); return; }
    mesh(g, b.w, b.h, b.d, b.x, b.y, b.z, M, 0.012);
    const knob = mat('#f3dfae', { metalness: 0.5, roughness: 0.35 }), panel = mat(new THREE.Color(c).lerp(new THREE.Color('#fff'), 0.1).getStyle());
    if (b.role === 'wardrobe' || b.role === 'narrow') { const n = b.role === 'narrow' ? 1 : 2, w = b.w / n; for (let i = 0; i < n; i++) { const x = b.x - b.w / 2 + w * (i + 0.5); mesh(g, w - 0.03, b.h - 0.12, 0.016, x, b.y + 0.03, front + 0.006, panel); mesh(g, 0.018, 0.16, 0.03, x + (i ? -1 : 1) * (w / 2 - 0.06), b.y, front + 0.028, knob); } }
    const rows = { tallboy: 5, drawers: 3, bedside: 2 }[b.role]; if (rows) { const cols = b.role === 'drawers' ? 2 : 1, w = b.w / cols, h = (b.h - 0.08) / rows; for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) { const x = b.x - b.w / 2 + w * (j + 0.5), y = b.y - b.h / 2 + 0.06 + h * (i + 0.5); mesh(g, w - 0.03, h - 0.022, 0.016, x, y, front + 0.006, panel); mesh(g, 0.1, 0.018, 0.026, x, y + h * 0.15, front + 0.026, knob); } }
  }
  /** Sleepers: a head on a pillow and a quilt over the rest. */
  function tuck(g, p, t) {
    const s = size(t), k = s.rails ? 0.5 : s.small ? 0.72 : 1, skins = ['#b9794f', '#e0ac86', '#7c4d33'], hairs = ['#20140f', '#5a3420', '#0f0c0c'];
    for (const [i, who] of p.people.entries()) {
      const [x, y, z] = who.head, pil = mesh(g, 0.5 * Math.max(k, 0.6), 0.11 * Math.max(k, 0.6), 0.34 * Math.max(k, 0.6), x, s.h + 0.045, z - 0.02, mat('#fffaf0'), 0.05), n = (Number(String(t.id).replace(/\D/g, '')) || 0) + i; pil.position.y = s.h + 0.05 * k;
      const head = new THREE.Mesh(shape('head' + who.r, () => new THREE.SphereGeometry(who.r, 28, 20)), mat(skins[n % 3])); head.scale.set(0.86, 0.9, 1.08); head.position.set(x, y + 0.035 * k, z); head.castShadow = true; head.userData.who = i; g.add(head);
      const hair = new THREE.Mesh(shape('hair' + who.r, () => new THREE.SphereGeometry(who.r * 1.08, 28, 20, 0, 6.29, 0, 1.75)), mat(hairs[n % 3])); hair.scale.set(0.9, 0.86, 1.1); hair.rotation.x = -1.35; hair.position.set(x, y + 0.03 * k, z - 0.018 * k); hair.userData.who = i; g.add(hair);
      const b = who.body; mesh(g, b.w * 1.06, b.h * 0.95, b.d, x, s.h + b.h * 0.45, b.z, mat(QUILTS[(t.id.length + String(t.id).charCodeAt(String(t.id).length - 1)) % 3]), 0.09);
    }
    const first = p.people[0]?.body || { d: s.d * 0.68, z: s.d * 0.13 }; const q = mat(QUILTS[(t.id.length + String(t.id).charCodeAt(String(t.id).length - 1)) % 3]);
    if (s.rails) return;
    const len = s.d / 2 - (first.z - first.d / 2) + 0.02, zz = first.z - first.d / 2 + len / 2; mesh(g, s.w + 0.03, 0.06, len, 0, s.h + 0.02, zz, q, 0.03); mesh(g, s.w + 0.035, 0.066, 0.2 * k, 0, s.h + 0.022, first.z - first.d / 2 + 0.06, mat('#fff6e6'), 0.03);
    for (const e of [-1, 1]) mesh(g, 0.02, s.h * 0.55, len, e * (s.w / 2 + 0.012), s.h * 0.75, zz, q, 0.01);
  }

  const FOV = 30, NEAR = 0.1;
  let lid, room, shellKey, plan = [], groups = [], walls = [], heat, strapsG = new THREE.Group();
  const heatCanvas = document.createElement('canvas'), heatTex = new THREE.CanvasTexture(heatCanvas); heatTex.colorSpace = THREE.SRGBColorSpace; heatTex.magFilter = THREE.LinearFilter;
  const boards = (() => { const c = document.createElement('canvas'); c.width = c.height = 1024; const g = c.getContext('2d'); for (let i = 0; i < 8; i++) { let y = -((i * 397) % 700); while (y < 1024) { const L = 420 + ((i * 131 + y * 7) % 260 + 260) % 260; g.fillStyle = ['#c8925a', '#bf8850', '#d09c65', '#c38d57'][Math.abs(i * 3 + Math.round(y / 100)) % 4]; g.fillRect(i * 128, y, 127, L - 1); g.fillStyle = 'rgba(70,35,12,.10)'; for (let k = 0; k < 7; k++) g.fillRect(i * 128 + 8 + k * 17, y, 1 + (k % 2), L); y += L; } g.fillStyle = 'rgba(60,30,10,.55)'; g.fillRect(i * 128 + 126, 0, 2, 1024); } const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t; })();

  function shell() {
    for (const w of walls) house.remove(w); walls = [];
    const { w, d, h = 2.5 } = room, T = 0.1, add = (g) => { house.add(g); walls.push(g); return g; };
    const base = add(new THREE.Group()), f = boards.clone(); f.repeat.set(w / 1.1, d / 1.1); f.needsUpdate = true;
    const floor = mesh(base, w + 2 * T, 0.12, d + 2 * T, w / 2, -0.06, d / 2, new THREE.MeshStandardMaterial({ map: f, roughness: 0.7 }), 0); floor.castShadow = false;
    heat = new THREE.Mesh(new THREE.PlaneGeometry(w, d), new THREE.MeshBasicMaterial({ map: heatTex, transparent: true, depthWrite: false, depthTest: false, toneMapped: false, opacity: 0.8 })); heat.renderOrder = 5; heat.rotation.x = -Math.PI / 2; heat.position.set(w / 2, 0.006, d / 2); heat.visible = false; base.add(heat);
    lid = mesh(base, w + 0.2, 0.05, d + 0.2, w / 2, h + 0.025, d / 2, mat('#efe3d3', { roughness: 1, emissive: '#8d8078', emissiveIntensity: 0.55 }), 0); lid.castShadow = false; lid.visible = false; // a ceiling, only seen from bed
    const paint = mat('#e9c7b4', { roughness: 0.95 }), skirt = mat('#fbf3e4'), [x0, z0, x1, z1] = doorway(room), dw = room.door.wall;
    for (let i = 0; i < 4; i++) {
      const g = add(new THREE.Group()), L = i % 2 ? d : w; g.userData.wall = i;
      g.position.set(i === 1 ? 0 : i === 3 ? w : w / 2, 0, i === 0 ? 0 : i === 2 ? d : d / 2); g.rotation.y = angle(i); // local +z looks into the room
      const door = dw === i ? (i % 2 ? (z0 + z1) / 2 - d / 2 : (x0 + x1) / 2 - w / 2) * (i === 1 || i === 2 ? -1 : 1) : null, bit = (a, b, y0, y1, m = paint, t = T, zz = -T / 2) => b - a > 0.01 && mesh(g, b - a, y1 - y0, t, (a + b) / 2, (y0 + y1) / 2, zz, m, 0);
      const ends = i % 2 ? L / 2 + T : L / 2;
      if (door === null) { bit(-ends, ends, 0, h); bit(-L / 2, L / 2, 0, 0.1, skirt, 0.015, 0.0075); }
      else { const a = door - 0.41, b = door + 0.41; bit(-ends, a, 0, h); bit(b, ends, 0, h); bit(a, b, 2.03, h); bit(-L / 2, a, 0, 0.1, skirt, 0.015, 0.0075); bit(b, L / 2, 0, 0.1, skirt, 0.015, 0.0075); mesh(g, 0.8, 2.02, 0.045, door, 1.01, -T / 2, mat('#f4ead8')); for (const y of [0.55, 1.45]) mesh(g, 0.56, 0.7, 0.012, door, y, -T / 2 + 0.026, mat('#e6d8c0')); mesh(g, 0.1, 0.025, 0.05, door + 0.3, 1, 0.01, mat('#c79a3d', { metalness: 0.7, roughness: 0.3 })); }
    }
    moon.position.set(w * 0.95 + 1.2, 6.2, d + 1.6); moon.target.position.set(w * 0.4, 0, d * 0.4); const r = Math.max(w, d) * 0.85 + 0.6; Object.assign(moon.shadow.camera, { left: -r, right: r, top: r, bottom: -r, near: 1, far: 14 }); moon.shadow.camera.updateProjectionMatrix();
  }

  /** Put the furniture where it stands. Pass a plan to draw exactly what was shaken. */
  function furnish(next, p) {
    room = next; const key = JSON.stringify([room.w, room.d, room.h, room.door]); if (key !== shellKey) { shellKey = key; shell(); }
    stage.clear(); bulbs.length = 0; plan = p || build(room, 0.4); groups = plan.map((q) => { const g = new THREE.Group(), t = room.things.find((o) => o.id === q.thing); g.userData.id = q.thing; if (q.kind === 'books') q.parts.forEach((b) => dress(g, q, b, t)); else q.parts.forEach((b) => dress(g, q, b, t)); if (q.people) tuck(g, q, t); g.position.set(...q.pos); g.rotation.set(q.tilt || 0, q.yaw, 0, 'YXZ'); stage.add(g); return g; });
    strapsG = new THREE.Group(); stage.add(strapsG);
    for (const t of room.things) if (t.strap && !KINDS[t.kind].wall) { const s = size(t), q = plan.find((o) => o.thing === t.id && o.kind === t.kind), g = groups[plan.indexOf(q)], top = Math.max(...q.parts.map((b) => b.y + b.h / 2)); for (const e of [-1, 1]) { const o = mesh(g, 0.05, 0.09, 0.03, e * s.w * 0.4, top + 0.02, (s.leans ? 0 : -s.d / 2) + 0.02, mat('#ff5a3c', { roughness: 0.4 }), 0.006); o.castShadow = false; } }
    bulbs.forEach((l, i) => { l.castShadow = i === 0; if (i === 0) { l.shadow.mapSize.set(512, 512); l.shadow.bias = -0.004; } });
  }

  // ---- looking ----
  /** Lying in bed: which bed, which sleeper, and where they look. */
  let bed = null; const eye = { yaw: 0, pitch: 0.35 };
  function lie(id, who = 0, at = []) {
    for (const g of groups) g.traverse((o) => { if (o.userData.who !== undefined) o.visible = true; });
    bed = null; const i = plan.findIndex((q) => q.thing === id && q.people); if (i < 0) return;
    bed = { g: groups[i], head: plan[i].people[who].head, r: plan[i].people[who].r }; bed.g.traverse((o) => { if (o.userData.who === who) o.visible = false; });
    eye.yaw = plan[i].yaw; eye.pitch = 0.2;
    // look at each candidate in turn, and take the first that isn't behind the pillow
    bed.g.updateWorldMatrix(true, false); const p = bed.g.localToWorld(new THREE.Vector3(...bed.head)), ahead = (g) => (g.position.x - p.x) * Math.sin(eye.yaw) + (g.position.z - p.z) * Math.cos(eye.yaw) > 0;
    const to = at.map((q) => groups[plan.findIndex((o) => o.thing === q)]).find((g) => g && ahead(g)); if (!to) return;
    const t = new THREE.Box3().setFromObject(to), c = t.getCenter(new THREE.Vector3()); eye.yaw = Math.atan2(c.x - p.x, c.z - p.z); eye.pitch = Math.max(0.1, Math.min(1.1, Math.atan2((c.y + t.max.y) / 2 - p.y, Math.hypot(c.x - p.x, c.z - p.z))));
  }
  const view = { yaw: -0.62, pitch: 0.72, zoom: 1, top: 0 };
  function aim() {
    const W = canvas.clientWidth || 1, H = canvas.clientHeight || 1; if (canvas.width !== Math.round(W * gl.getPixelRatio()) || canvas.height !== Math.round(H * gl.getPixelRatio())) gl.setSize(W, H, false);
    if (!room) return; cam.aspect = W / H; if (lid) lid.visible = !!bed; cam.fov = bed ? (W < H * 1.1 ? 88 : 72) : FOV; cam.near = bed ? 0.03 : NEAR;
    if (bed) {
      bed.g.updateWorldMatrix(true, false); cam.position.copy(bed.g.localToWorld(new THREE.Vector3(bed.head[0], bed.head[1] + bed.r + 0.1, bed.head[2] + 0.02))).addScaledVector(house.position, -0.35);
      cam.lookAt(cam.position.x + Math.sin(eye.yaw) * Math.cos(eye.pitch), cam.position.y + Math.sin(eye.pitch), cam.position.z + Math.cos(eye.yaw) * Math.cos(eye.pitch)); cam.updateProjectionMatrix(); for (const g of walls) g.visible = true; return;
    }
    const c = new THREE.Vector3(room.w / 2, 0.75, room.d / 2), dir = new THREE.Vector3(Math.sin(view.yaw) * Math.cos(view.pitch), Math.sin(view.pitch), Math.cos(view.yaw) * Math.cos(view.pitch));
    // back off until every corner of the room is in frame
    const right = new THREE.Vector3(Math.cos(view.yaw), 0, -Math.sin(view.yaw)), up = new THREE.Vector3().crossVectors(dir, right), tv = Math.tan(cam.fov * Math.PI / 360), th = tv * cam.aspect; let far = 0; const p = new THREE.Vector3();
    for (const x of [-0.1, room.w + 0.1]) for (const y of [-0.1, room.h || 2.5]) for (const z of [-0.1, room.d + 0.1]) { p.set(x, y, z).sub(c); far = Math.max(far, p.dot(dir) + Math.abs(p.dot(right)) / th, p.dot(dir) + Math.abs(p.dot(up)) / tv); }
    cam.position.copy(c).addScaledVector(dir, far * 1.02 / view.zoom); cam.lookAt(c); cam.updateProjectionMatrix();
    for (const g of walls) if (g.userData.wall !== undefined) { const a = angle(g.userData.wall), open = Math.sin(a) * dir.x + Math.cos(a) * dir.z < 0.05; g.visible = !open; }
  }
  const draw = () => { aim(); if (room) gl.render(scene, cam); };
  const resize = () => { gl.setPixelRatio(Math.min(devicePixelRatio, 2)); draw(); };

  // ---- pointing ----
  const ray = new THREE.Raycaster(), v2 = new THREE.Vector2(), aimAt = (e) => { const r = canvas.getBoundingClientRect(); v2.set((e.clientX - r.left) / r.width * 2 - 1, 1 - (e.clientY - r.top) / r.height * 2); ray.setFromCamera(v2, cam); };
  const pick = (e) => { aimAt(e); const hit = ray.intersectObjects(groups, true)[0]; if (!hit) return null; let o = hit.object; while (o && !o.userData.id) o = o.parent; return o ? { id: o.userData.id, y: hit.point.y, x: hit.point.x, z: hit.point.z } : null; };
  const onLevel = (e, y) => { aimAt(e); const o = ray.ray.origin, d = ray.ray.direction, k = (y - o.y) / d.y; return k > 0 ? { x: o.x + d.x * k, z: o.z + d.z * k } : null; };
  /** Where the pointer meets a wall we can see: {turn, along, y}. */
  const onWall = (e) => { aimAt(e); const { origin: o, direction: d } = ray.ray; let best = null; for (let i = 0; i < 4; i++) { if (!walls.some((g) => g.userData.wall === i && g.visible)) continue; const ax = i % 2 ? 'x' : 'z', k = ((i === 2 ? room.d : i === 3 ? room.w : 0) - o[ax]) / d[ax], p = { x: o.x + d.x * k, y: o.y + d.y * k, z: o.z + d.z * k }, along = i % 2 ? p.z : p.x, L = i % 2 ? room.d : room.w; const off = Math.max(0, -along, along - L); if (k > 0 && (!best || off < best.off)) best = { turn: i, along: Math.max(0, Math.min(L, along)), y: p.y, off }; } return best; };

  const ring = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: '#ffffff', depthTest: false, transparent: true })); ring.renderOrder = 9; house.add(ring);
  function mark(id, bad) {
    ring.visible = !!id; if (!id) return; const box = new THREE.Box3(), g = groups.filter((o) => o.userData.id === id); if (!g.length) { ring.visible = false; return; } house.updateMatrixWorld(); for (const o of g) box.expandByObject(o); box.translate(house.position.clone().negate());
    ring.geometry.dispose(); const s = box.getSize(new THREE.Vector3()).addScalar(0.03), c = box.getCenter(new THREE.Vector3()), b = new THREE.BoxGeometry(s.x, s.y, s.z); ring.geometry = new THREE.EdgesGeometry(b); b.dispose(); ring.position.copy(c); ring.material.color.set(bad ? '#ff3a20' : '#ffffff');
  }

  /** Paint how often something heavy came down on each patch of floor. share: 0..1 for each cell. */
  function paintHeat(share, nx, nz) {
    if (!share) { if (heat) heat.visible = false; return; }
    heatCanvas.width = nx; heatCanvas.height = nz; const g = heatCanvas.getContext('2d'), im = g.createImageData(nx, nz), top = Math.max(0.05, ...share);
    for (let i = 0; i < nx * nz; i++) { const v = share[i] / top; im.data.set([255, Math.round(120 - 95 * v), Math.round(70 - 50 * v), v < 0.02 ? 0 : Math.round(70 + 180 * Math.min(1, v * 1.4))], i * 4); }
    g.putImageData(im, 0, 0); heatTex.dispose(); heatTex.needsUpdate = true; heat.visible = true;
  }
  /** Turn to look at a wall from inside. */
  const face = (i) => { view.yaw = [-0.62, 0.95, 2.52, -2.19][i] + (i === 3 ? 1.24 : 0); };
  /** Show frame f (may fall between two) of a film. */
  function frame(film, f, off) {
    const i = Math.max(0, Math.min(film.frames.length - 1, Math.floor(f))), j = Math.min(film.frames.length - 1, i + 1), u = Math.max(0, Math.min(1, f - i)), A = film.frames[i], B = film.frames[j], q = new THREE.Quaternion(), r = new THREE.Quaternion();
    groups.forEach((g, k) => { const o = k * 7; g.position.set(A[o] + (B[o] - A[o]) * u, A[o + 1] + (B[o + 1] - A[o + 1]) * u, A[o + 2] + (B[o + 2] - A[o + 2]) * u); q.set(A[o + 3], A[o + 4], A[o + 5], A[o + 6]); r.set(B[o + 3], B[o + 4], B[o + 5], B[o + 6]); g.quaternion.copy(q.slerp(r, u)); });
    house.position.set(...(off || [0, 0, 0]));
  }
  const still = () => { house.position.set(0, 0, 0); };
  const night = (k) => { sky.intensity = 1.15 - 0.5 * k; moon.intensity = 2.2 - 0.9 * k; moon.color.set('#fff3e0').lerp(new THREE.Color('#a9c4ff'), k); sky.color.set('#dfe9ff').lerp(new THREE.Color('#8fa8e8'), k); };
  return { face, lie, eye, furnish, draw, resize, view, pick, onLevel, onWall, mark, paintHeat, frame, still, night, project: (x, y, z) => { const p = new THREE.Vector3(x, y, z).project(cam); return [(p.x + 1) / 2 * canvas.clientWidth, (1 - p.y) / 2 * canvas.clientHeight]; } };
}
