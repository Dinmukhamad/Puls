/**
 * The mini city's 3D scene (pages/MiniCityCard.tsx). Loaded only when the card comes into view, so the
 * home screen opens as fast as before. It shares the big city's renderer startup (city3d/engine/renderer.ts)
 * but forces WebGL2: a small toy should not hold a WebGPU device.
 *
 * Turning by hand (drag, swipe, arrow keys) grows the city one lot per GROW_STEP; the slow idle turn and
 * nothing else does. With reduced motion there is no idle turn and lots appear without the bounce.
 */
import * as THREE from "three/webgpu";
import { createRenderer, pixelRatio, type RendererHandle } from "../../city3d/engine/renderer";
import { GROW_STEP, ISLAND_RADIUS, RISE_MS, START_LOTS, easeOutBack, layoutLots, lotHeight, lotsBuilt, type Lot } from "./miniCityLogic";

export interface MiniCity {
  readonly total: number;
  /** Takes the city back to its first lots, as before the operator touched it. */
  reset(): void;
  dispose(): void;
}

export interface MiniCityOptions {
  reducedMotion: boolean;
  /** Called whenever the number of standing lots changes, and once at the start. */
  onBuilt: (built: number, total: number) => void;
  signal?: AbortSignal;
}

const WALLS = ["#fff0cb", "#ffd9a8", "#f7c6b5", "#d9ecff", "#e6f4d7"];
const ROOFS = ["#e96d4d", "#d9534f", "#6f8fd8", "#f0a03c"];
const GLASS = "#64c2e4", GLASS_DARK = "#3f8fb8", ROAD = "#5b6170", GRASS = "#7ccf6a", DIRT = "#c98d5a";
const LEAVES = ["#4caf50", "#3d9a46", "#67bd58"], TRUNK = "#8a5a3c", AWNINGS = ["#ffc24a", "#ff7a6b", "#7cc4ff"];

/**
 * What must stay in the frame at every turn: the sea ring, the island's underside rim and the towers' tops,
 * each sampled around a circle (the island turns, so only circles stay the same).
 */
const FRAME_POINTS: [number, number, number][] = [];
for (let k = 0; k < 24; k++) {
  const a = (k / 24) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
  FRAME_POINTS.push([c * ISLAND_RADIUS * 1.12, -0.5, s * ISLAND_RADIUS * 1.12]);
  FRAME_POINTS.push([c * ISLAND_RADIUS * 0.9, -0.9, s * ISLAND_RADIUS * 0.9]);
  FRAME_POINTS.push([c * 3, 4.6, s * 3]);
}

/** Radians of turn per pixel dragged, the idle turn and how fast a flick slows down. */
const DRAG = 0.012, IDLE_SPEED = 0.12, IDLE_AFTER_MS = 2500, FRICTION = 4, MAX_FLICK = 3;

export async function createMiniCity(canvas: HTMLCanvasElement, options: MiniCityOptions): Promise<MiniCity> {
  const mobile = (canvas.parentElement?.clientWidth ?? 800) < 600;
  const handle: RendererHandle = await createRenderer(canvas, { forceWebGL: true, mobile, signal: options.signal });
  const { renderer } = handle;
  renderer.setClearColor(0x000000, 0);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 200);
  scene.add(new THREE.HemisphereLight("#ffffff", "#7a9a6a", 2.2));
  const sun = new THREE.DirectionalLight("#fff4e0", 2.6);
  sun.position.set(6, 10, 5);
  scene.add(sun);

  const materials = new Map<string, THREE.MeshStandardMaterial>();
  const geometries: THREE.BufferGeometry[] = [];
  const paint = (color: string) => {
    let material = materials.get(color);
    if (!material) { material = new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0, flatShading: true }); materials.set(color, material); }
    return material;
  };
  const mesh = (geometry: THREE.BufferGeometry, color: string, x = 0, y = 0, z = 0) => {
    geometries.push(geometry);
    const m = new THREE.Mesh(geometry, paint(color));
    m.position.set(x, y, z);
    return m;
  };
  const box = (w: number, h: number, d: number, color: string, x = 0, y = h / 2, z = 0) => mesh(new THREE.BoxGeometry(w, h, d), color, x, y, z);

  // The island turns; the camera, the sun and the sea stay put, so the light moves over the buildings.
  const world = new THREE.Group();
  scene.add(world);
  const sea = mesh(new THREE.CircleGeometry(ISLAND_RADIUS * 1.12, 48), GLASS, 0, -0.5, 0);
  sea.rotation.x = -Math.PI / 2;
  scene.add(sea);
  const island = new THREE.Mesh(new THREE.CylinderGeometry(ISLAND_RADIUS, ISLAND_RADIUS * 0.9, 0.9, 48), [paint(DIRT), paint(GRASS), paint(DIRT)]);
  geometries.push(island.geometry);
  island.position.y = -0.45;
  world.add(island);
  for (const along of ["x", "z"] as const) {
    const length = ISLAND_RADIUS * 1.9;
    const road = box(along === "x" ? length : 1, 0.04, along === "x" ? 1 : length, ROAD, 0, 0.02, 0);
    world.add(road);
    for (let k = -5; k <= 5; k++) {
      if (Math.abs(k) < 1) continue;
      world.add(box(along === "x" ? 0.35 : 0.06, 0.05, along === "x" ? 0.06 : 0.35, "#f4f1e8", along === "x" ? k * 1.05 : 0, 0.03, along === "x" ? 0 : k * 1.05));
    }
  }
  world.add(mesh(new THREE.CylinderGeometry(1, 1, 0.06, 32), "#f3e2b8", 0, 0.05, 0));
  world.add(mesh(new THREE.CylinderGeometry(0.45, 0.55, 0.25, 16), "#d9d2c3", 0, 0.2, 0));
  world.add(mesh(new THREE.SphereGeometry(0.22, 12, 8), "#8fd8f0", 0, 0.42, 0));

  const lots = layoutLots();
  const groups = lots.map((lot) => { const g = buildLot(lot); g.position.set(lot.x, 0, lot.z); g.visible = false; world.add(g); return g; });
  const risingSince = new Map<number, number>();

  function buildLot(lot: Lot): THREE.Group {
    const g = new THREE.Group();
    const pick = <T,>(list: T[], salt = 0) => list[(lot.seed * 7 + salt) % list.length];
    const height = lotHeight(lot), wall = pick(WALLS);
    g.add(box(1.4, 0.03, 1.4, "#cfe8b8", 0, 0.015, 0));
    if (lot.kind === "park") {
      g.add(box(1.3, 0.05, 1.3, "#67bd58", 0, 0.04, 0));
      for (const [tx, tz] of [[-0.35, -0.3], [0.38, -0.1], [-0.1, 0.4]]) g.add(tree(tx, tz, 0.8 + ((lot.seed + tx * 10) % 3) * 0.12));
      g.add(box(0.5, 0.08, 0.14, "#b07a4f", 0.25, 0.1, 0.42));
    } else if (lot.kind === "house") {
      g.add(box(0.95, height, 0.85, wall));
      const roof = mesh(new THREE.ConeGeometry(0.78, 0.55, 4), pick(ROOFS), 0, height + 0.27, 0);
      roof.rotation.y = Math.PI / 4;
      g.add(roof);
      g.add(box(0.22, 0.38, 0.04, "#7a4e35", 0, 0.19, 0.44));
      for (const side of [-0.28, 0.28]) g.add(box(0.2, 0.2, 0.04, GLASS, side, 0.45, 0.44));
      g.add(tree(0.55, -0.45, 0.6));
    } else if (lot.kind === "shop") {
      g.add(box(1.2, height, 1, wall));
      g.add(box(1.0, 0.32, 0.04, GLASS, 0, 0.24, 0.51));
      g.add(box(1.28, 0.08, 0.32, pick(AWNINGS), 0, height - 0.05, 0.62));
      g.add(box(1.24, 0.06, 1.04, "#ffffff", 0, height + 0.03, 0));
    } else if (lot.kind === "block") {
      g.add(box(1.1, height, 1.1, wall));
      // Ribbon windows on every side: the city turns, so there is no back.
      for (let y = 0.35; y < height - 0.1; y += 0.42) g.add(box(1.14, 0.16, 1.14, GLASS, 0, y, 0));
      g.add(box(1.16, 0.08, 1.16, pick(ROOFS, 1), 0, height + 0.04, 0));
    } else {
      const office = lot.kind === "office";
      g.add(box(office ? 1.15 : 0.95, height, office ? 1.15 : 0.95, office ? GLASS : GLASS_DARK));
      for (let y = 0.5; y < height; y += 0.5) g.add(box(office ? 1.18 : 0.98, 0.07, office ? 1.18 : 0.98, wall, 0, y, 0));
      g.add(box(office ? 0.7 : 0.5, 0.18, office ? 0.7 : 0.5, "#e8e4da", 0, height + 0.09, 0));
      if (!office) g.add(box(0.05, 0.6, 0.05, "#d9534f", 0, height + 0.48, 0));
    }
    return g;
  }

  function tree(x: number, z: number, size: number): THREE.Group {
    const t = new THREE.Group();
    t.add(mesh(new THREE.CylinderGeometry(0.05, 0.07, 0.32 * size, 6), TRUNK, 0, 0.16 * size, 0));
    t.add(mesh(new THREE.IcosahedronGeometry(0.26 * size, 0), LEAVES[Math.round(Math.abs(x * 10 + z * 7)) % LEAVES.length], 0, 0.5 * size, 0));
    t.position.set(x, 0, z);
    return t;
  }

  // ---- growth --------------------------------------------------------------------------------
  let turned = 0, built = 0;
  function grow(now: number) {
    const target = lotsBuilt(turned, lots.length, START_LOTS);
    if (target === built) return;
    for (let i = built; i < target; i++) { groups[i].visible = true; risingSince.set(i, options.reducedMotion ? now - RISE_MS : now); }
    built = target;
    options.onBuilt(built, lots.length);
  }

  // ---- turning by hand -----------------------------------------------------------------------
  let yaw = -0.6, velocity = 0, dragging: { id: number; x: number; t: number } | null = null, lastTouch = -Infinity;
  const turnBy = (delta: number, now: number) => { world.rotation.y = yaw += delta; turned += Math.abs(delta); lastTouch = now; grow(now); };
  const down = (e: PointerEvent) => {
    if (e.button > 0) return;
    dragging = { id: e.pointerId, x: e.clientX, t: e.timeStamp };
    velocity = 0;
    canvas.setPointerCapture(e.pointerId);
    canvas.classList.add("is-dragging");
    wake();
  };
  const move = (e: PointerEvent) => {
    if (!dragging || e.pointerId !== dragging.id) return;
    const delta = (e.clientX - dragging.x) * DRAG, dt = Math.max(16, e.timeStamp - dragging.t) / 1000;
    // Smoothed and capped: a fast flick coasts at most MAX_FLICK / FRICTION radians (about one lot).
    velocity = Math.max(-MAX_FLICK, Math.min(MAX_FLICK, velocity * 0.6 + (delta / dt) * 0.4));
    dragging = { id: e.pointerId, x: e.clientX, t: e.timeStamp };
    turnBy(delta, performance.now());
    wake();
  };
  const up = (e: PointerEvent) => {
    if (!dragging || e.pointerId !== dragging.id) return;
    dragging = null;
    canvas.classList.remove("is-dragging");
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    if (options.reducedMotion) velocity = 0;
    wake();
  };
  const key = (e: KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    // One press, one lot.
    turnBy((e.key === "ArrowLeft" ? -1 : 1) * GROW_STEP, performance.now());
    wake();
  };
  canvas.addEventListener("pointerdown", down);
  canvas.addEventListener("pointermove", move);
  canvas.addEventListener("pointerup", up);
  canvas.addEventListener("pointercancel", up);
  canvas.addEventListener("keydown", key);

  // ---- size ----------------------------------------------------------------------------------
  function resize() {
    const host = canvas.parentElement;
    const width = Math.max(1, host?.clientWidth ?? 1), height = Math.max(1, host?.clientHeight ?? 1);
    renderer.setPixelRatio(pixelRatio(width < 600, 1, 1.5));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    // Keep the whole island in view on narrow and wide cards alike, seen from 35° above. Perspective makes
    // the near rim reach further down than a formula on the radius says, so the camera backs off until the
    // sea ring, the island's underside and the tallest towers fit at every turn of the island.
    const elevation = THREE.MathUtils.degToRad(35), focus = 0.6, point = new THREE.Vector3();
    const place = (distance: number) => {
      camera.position.set(0, Math.sin(elevation) * distance + focus, Math.cos(elevation) * distance);
      camera.lookAt(0, focus, 0);
      camera.updateMatrixWorld();
    };
    const fits = () => FRAME_POINTS.every(([x, y, z]) => {
      point.set(x, y, z).project(camera);
      return Math.abs(point.x) <= 0.94 && Math.abs(point.y) <= 0.9;
    });
    let distance = 12;
    place(distance);
    for (let i = 0; i < 60 && !fits(); i++) place(distance *= 1.04);
    wake();
  }
  const sizes = new ResizeObserver(resize);
  if (canvas.parentElement) sizes.observe(canvas.parentElement);

  // ---- frames: only while something moves and the card is on screen --------------------------
  let visible = true, frame = 0, last = performance.now(), drawn = -Infinity, disposed = false;
  const seen = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; wake(); });
  seen.observe(canvas);
  const onVisibility = () => wake();
  document.addEventListener("visibilitychange", onVisibility);

  function wake() { if (!frame && !disposed) { last = performance.now(); frame = requestAnimationFrame(tick); } }
  function tick(now: number) {
    frame = 0;
    if (disposed || !visible || document.hidden) return;
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    let moving = !!dragging, busy = !!dragging;
    if (!dragging && Math.abs(velocity) > 0.02) {
      turnBy(velocity * dt, now);
      velocity *= Math.exp(-FRICTION * dt);
      moving = busy = true;
    } else if (!dragging && !options.reducedMotion) {
      // The idle turn shows the city off but does not grow it; until it starts the loop keeps waiting.
      if (now - lastTouch > IDLE_AFTER_MS) world.rotation.y = yaw += IDLE_SPEED * dt;
      moving = true;
    }
    for (const [i, since] of risingSince) {
      const t = (now - since) / RISE_MS;
      const s = t >= 1 ? 1 : easeOutBack(t);
      groups[i].scale.set(0.6 + 0.4 * Math.min(1, s), Math.max(0.001, s), 0.6 + 0.4 * Math.min(1, s));
      if (t >= 1) risingSince.delete(i); else moving = busy = true;
    }
    // Only the idle turn: 30 frames a second are enough and spare the battery on the home screen.
    // A single frame asked for by a resize or a reset (nothing moving) is always drawn.
    if (busy || !moving || now - drawn >= 32) { renderer.render(scene, camera); drawn = now; }
    if (moving) frame = requestAnimationFrame(tick);
  }

  for (let i = 0; i < Math.min(START_LOTS, lots.length); i++) { groups[i].visible = true; groups[i].scale.set(1, 1, 1); }
  built = Math.min(START_LOTS, lots.length);
  world.rotation.y = yaw;
  options.onBuilt(built, lots.length);
  resize();

  return {
    total: lots.length,
    reset() {
      turned = 0;
      groups.forEach((g, i) => { g.visible = i < START_LOTS; g.scale.set(1, 1, 1); });
      risingSince.clear();
      built = Math.min(START_LOTS, lots.length);
      options.onBuilt(built, lots.length);
      wake();
    },
    dispose() {
      disposed = true;
      if (frame) cancelAnimationFrame(frame);
      sizes.disconnect();
      seen.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", up);
      canvas.removeEventListener("pointercancel", up);
      canvas.removeEventListener("keydown", key);
      geometries.forEach((g) => g.dispose());
      materials.forEach((m) => m.dispose());
      handle.dispose();
    },
  };
}
