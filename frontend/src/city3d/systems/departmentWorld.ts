/** Two departmental roots share the renderer, sky, camera and catalogue. Only the active root ticks. */
import * as THREE from "three/webgpu";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { color, float, floor, fract, fwidth, hash, materialColor, max, mix, normalGeometry, positionGeometry, smoothstep, step, uniform, vec2, type ShaderNodeObject } from "three/tsl";
import type { CityWorld, DepartmentId } from "../../api/cityWorld";
import type { CityContext } from "../engine/context";
import type { Catalogue } from "../assets/catalogue";
import type { Model } from "../assets/loader";
import { createInstancePools } from "../render/instances";
import { createMountains } from "../render/mountains";
import { RELIEF_END } from "../world/relief";
import { PORTAL_AT, RAIL_LINES, STATION, railHeading, railPoint, type RailLine } from "../world/railway";
import { loadModels, disposeModels } from "../assets/loader";
import portalUrl from "../../pages/city/models/railway-portal.glb?url";
import stationUrl from "../../pages/city/models/railway-station.glb?url";
import { createTerrain } from "../render/terrain";
import { createWater } from "../render/water";
import { createTraffic } from "./traffic";
import { createCrowd } from "./crowd";
import { disposeTree } from "./districts";
import { FACE, MeshBuilder, WORLD_METRES, bakeOcclusion, box, facadeMaterial, rgb, sphere, type BoxOptions } from "../assets/facade";
import { mergeStatic } from "../assets/landmarks";
import { generateSalesWorld, SALES_CENTERS } from "../world/sales";
import { landGrid, type LandGrid } from "../world/land";
import { FIRST_LAYOUT, districtLayout, districtNumber } from "../world/estateGrid";
import { detailedMaterialCopy, refineModelSurfaces, surfaceMaterial } from "../assets/surfaceDetail";
import { skyLook, type SkyLook } from "../render/sky";
import { districtMainFrame, landmarkBounds } from "../world/districtLandmark";
import { createEstates, type Estates, type EstateFocusView } from "./estates";
import type { CityBuildView, CityEstateView, EstatePick, EstateTarget } from "../types";

export interface DepartmentWorld {
  show(id: DepartmentId): void; setConfig(config: CityWorld): void;
  frame(dt: number, now: number, moved: boolean): void;
  /** Just before the static shadow map is redrawn (index.ts): the lake city's pools, when it is on screen. */
  shadowRedraw(): void;
  setNight(night: boolean): void; setTraffic(active: boolean): void;
  point(id: string): THREE.Vector3 | undefined;
  railway(progress: number): THREE.Vector3;
  /** Camera azimuths for the trip in the city on screen: following the train out, and arriving at its station. */
  railView(): { departure: number; arrival: number };
  /** Team district land: buildings, projects and the headquarters stage of every district of a city. */
  setEstates(city: DepartmentId, view: CityEstateView | null): void;
  setBuild(view: CityBuildView | null): void;
  focusEstate(target: EstateTarget, distance: number, polar: number): EstateFocusView | null;
  dispose(): void;
}
const WALL = "#fff0cb", GLASS = "#64c2e4", DARK = "#365f83", GOLD = "#ffc24a", GREEN = "#67bd58";
const materialSets = new WeakMap<THREE.Object3D, Map<string, THREE.MeshStandardNodeMaterial>>();
/** Static room grid on station glass; walls and the train's own lamps do not enter this material. */
function stationWindows(material: THREE.MeshStandardNodeMaterial) {
  if (material.userData.windowNight) return material;
  const level = uniform(0), side = step(.5, normalGeometry.x.abs());
  const q = vec2(mix(positionGeometry.x, positionGeometry.z, side).div(1.4), positionGeometry.y.div(1.6));
  const cell = floor(q), f = fract(q), aa = max(fwidth(q.x), fwidth(q.y));
  // hash() turns its seed into an unsigned integer: a negative seed becomes 0 on WebGPU (and is undefined on WebGL),
  // and the station's glass reaches below x = 0, so the cells are moved into positive numbers first.
  const h = hash(cell.x.add(1024).mul(37).add(cell.y.add(1024).mul(113)).add(19));
  const pane = smoothstep(.07, .12, f.x).mul(float(1).sub(smoothstep(.88, .93, f.x)))
    .mul(smoothstep(.09, .15, f.y)).mul(float(1).sub(smoothstep(.85, .91, f.y)))
    .mul(float(1).sub(step(.5, normalGeometry.y.abs())))
    .mul(float(1).sub(smoothstep(.2, .55, aa)));
  const day = (material.colorNode ?? materialColor) as ShaderNodeObject<THREE.Node>;
  const dayEmission = material.emissiveNode as ShaderNodeObject<THREE.Node> | null;
  material.colorNode = mix(day, color("#000000"), level);
  const rooms = color("#ffd06f").mul(step(.79, h)).mul(pane).mul(level).mul(.9);
  material.emissiveNode = dayEmission ? dayEmission.mul(level.oneMinus()).add(rooms) : rooms;
  material.userData.windowNight = level;
  return material;
}
function builder(root: THREE.Object3D, look: SkyLook | null = null, rooms = false) {
  const materials = materialSets.get(root) ?? new Map<string, THREE.MeshStandardNodeMaterial>(); materialSets.set(root, materials);
  return (w: number, h: number, d: number, x: number, y: number, z: number, color: string) => {
    if (!materials.has(color)) {
      const material = surfaceMaterial({ color, look, finish: color === GLASS ? "glass" : "paint", roughness: color === GLASS ? .32 : .82, metalness: color === GLASS ? .04 : .02 });
      materials.set(color, rooms && color === GLASS ? stationWindows(material) : material);
    }
    const geometry = Math.min(w, h, d) > .28 ? new RoundedBoxGeometry(w, h, d, 1, Math.min(.18, w / 7, h / 7, d / 7)) : new THREE.BoxGeometry(w, h, d);
    const mesh = new THREE.Mesh(geometry, materials.get(color)!);
    mesh.position.set(x, y, z); mesh.castShadow = mesh.receiveShadow = true; root.add(mesh); return mesh;
  };
}
/**
 * The lake city's rounded cartoon campus office, in world units on its 10 × 10 plaza: a
 * white body with windows all round and curtain glass on its fronts between pilasters (gold on every other one), a
 * floor band every 1.25, a dark cornice under a green roof, a gold canopy over the doors, planters either side.
 */
function campusOffice(mb: MeshBuilder, x: number, z: number, index: number) {
  const S = (v: number) => v * WORLD_METRES, h = 3.4 + (index % 3) * .7, wall = rgb(WALL), pilaster = rgb(index % 2 ? GOLD : WALL);
  const b = (w: number, hh: number, d: number, cx: number, y0: number, cz: number, o: BoxOptions) => box(mb, [S(cx - w / 2), S(y0), S(cz - d / 2), S(cx + w / 2), S(y0 + hh), S(cz + d / 2)], o);
  b(10, .3, 10, x, .2, z, { c: .2, kind: FACE.trim, col: rgb("#f1d9b0"), top: FACE.trim });
  b(7.6, h, 6, x, .5, z, { c: .75, kind: FACE.window, col: wall, top: FACE.deck, bay: 3, floor: S(1.25), winW: .6, winH: .6, shift: index });
  for (const side of [-1, 1]) b(6.8, h - .8, .12, x, .9, z + side * 3.03, { c: 0, kind: FACE.curtain, col: rgb("#7bcce5"), top: FACE.deck, bay: 2.25, floor: S(1.25), v0: -S(.9), shift: index + side, occlude: false });
  for (const dx of [-3.5, -1.2, 1.2, 3.5]) b(.2, h, 6.3, x + dx, .5, z, { c: .04, kind: index % 2 ? FACE.metal : FACE.trim, col: pilaster, top: FACE.trim, occlude: false });
  mb.detail(() => { for (let y = 1; y < h; y += 1.25) b(7.6, .13, 6.3, x, .5 + y - .065, z, { c: 0, kind: FACE.trim, col: wall, top: FACE.trim, occlude: false }); });
  b(8.2, .35, 6.6, x, h + .425, z, { c: .06, kind: FACE.trim, col: rgb(DARK), top: FACE.deck });
  b(5.6, .3, 4, x, h + .7, z, { c: .05, kind: FACE.leaf, col: rgb(GREEN), top: FACE.leaf });
  mb.detail(() => {
    for (const dx of [-1.1, 1.1]) {
      b(.8, .14, .8, x + dx, h + .78, z - .45, { c: .025, kind: FACE.metal, col: rgb("#bad9df"), top: FACE.metal, occlude: false });
      for (const offset of [-.2, .2]) b(.09, .06, .65, x + dx + offset, h + .92, z - .45, { c: 0, kind: FACE.trim, col: rgb(DARK), top: FACE.trim, occlude: false });
    }
    b(2.25, .08, .42, x, .46, z + 3.45, { c: .02, kind: FACE.trim, col: rgb("#eed6a8"), top: FACE.trim, occlude: false });
    for (const dx of [-.37, .37]) b(.035, .33, .04, x + dx, 1.05, z + 3.29, { c: .008, kind: FACE.metal, col: rgb("#bee0e6"), top: FACE.metal, occlude: false });
  });
  b(3.1, .2, 1.9, x, 1.7, z + 3.5, { c: .03, kind: FACE.metal, col: rgb(GOLD), top: FACE.metal, bottom: true, occlude: false });
  b(2, 1.4, .15, x, .45, z + 3.2, { c: 0, kind: FACE.curtain, col: rgb("#4a9ac1"), top: FACE.trim, bay: 1, floor: S(1.4), occlude: false });
  for (const dx of [-3.2, 3.2]) { b(1.2, .5, 1.2, x + dx, .45, z + 3.8, { c: .18, kind: FACE.wall, col: wall, top: FACE.trim }); sphere(mb, { x: S(x + dx), y: S(1.15), z: S(z + 3.8), r: S(.55), rise: S(.42), seg: 10, rings: 3, kind: FACE.leaf, col: rgb(GREEN) }); }
}
const STONE = "#e6c58f", STONE_DARK = "#b99462", TUNNEL = "#283f5b", PULS = "#9670e6", GROUND_Y = .2;
/** Lamps that shine day and night: the tunnel's lights, the signal, the buffer stop's lamp. */
const glows = new Map<string, THREE.MeshBasicNodeMaterial>();
function glow(color: string) {
  if (!glows.has(color)) glows.set(color, new THREE.MeshBasicNodeMaterial({ color }));
  return glows.get(color)!;
}
/**
 * The terminus at the town's edge and the short line out into the hills (world/railway.ts): the forecourt across
 * the end of the track, the station building behind it on a floor slab that runs on to the platform under its
 * canopy, the track in its cutting, and the portal in the hill's face. The building and the portal are models
 * that arrive later (railway-station.glb, railway-portal.glb); drawn ones stand in until then, or for good if
 * they cannot load. Built in the line's own frame: u along the track from the buffer stop (local +z), w across
 * it, positive on the station's side. `city` picks the name on the station's boards.
 */
function station(line: RailLine, city: DepartmentId, look: SkyLook | null) {
  const root = new THREE.Group(), fixed = new THREE.Group(), train = new THREE.Group(); root.add(fixed, train);
  const b = builder(fixed, look), t = builder(train, look), G = GROUND_Y, L = line.length, F = STATION.floor, x = (w: number) => -line.side * w;
  const box = (across: number, height: number, along: number, w: number, y: number, u: number, color: string) => b(across, height, along, x(w), y, u, color);
  const lamp = (across: number, height: number, along: number, w: number, y: number, u: number, color: string) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(across, height, along), glow(color)); mesh.position.set(x(w), y, u); fixed.add(mesh);
  };
  // The forecourt with planters and two lamps.
  box(17.5, .06, 5.4, 3.75, G + .03, -13.3, "#f6dfb8");
  for (const w of [-3.4, 10.9]) { box(1.3, .5, 1.3, w, G + .25, -14.2, WALL); box(1.1, .3, 1.1, w, G + .62, -14.2, GREEN); }
  for (const w of [-1.4, 8.9]) { box(.12, 3, .12, w, G + 1.5, -15.2, DARK); box(.45, .3, .45, w, G + 3.1, -15.2, GLASS); }
  // The floor slab under the building out to the platform, a step up to it from the forecourt.
  box(17, F, 9.2, 4, G + F / 2, -6, "#edd5ab"); box(17, F / 2, .45, 4, G + F / 4, -10.82, "#edd5ab");
  // The platform along the track under its canopy, its edge marked yellow, two benches.
  box(3.4, F, 22, 3.6, G + F / 2, 9.5, "#edd5ab"); box(.14, .02, 22, 2.12, G + F + .01, 9.5, "#ffcb42");
  for (const u of [1, 6, 11, 16]) box(.16, 3.3, .16, 4.6, G + F + 1.65, u, GOLD);
  box(4.6, .25, 19.5, 3.7, G + F + 3.45, 8.5, DARK); box(.4, .06, 18.5, 3.2, G + F + 3.3, 8.5, GLASS);
  for (const u of [3.5, 13.5]) box(.5, .4, 1.4, 4.6, G + F + .2, u, "#d38b51");
  // The track from the buffer stop, through the cutting, into the tunnel.
  const along = L + 22.5, middle = (L + 21.5) / 2;
  box(3.2, .18, along, 0, G + .09, middle, "#d6bb8c");
  for (const w of [-.55, .55]) box(.1, .12, along, w, G + .24, middle, DARK);
  for (let u = .3; u < L + 21; u += .9) box(2.3, .08, .26, 0, G + .2, u, "#b78651");
  box(2.2, .9, .4, 0, G + .65, -.3, "#eb705b"); lamp(.3, .3, .1, 0, G + 1.25, -.52, "#ff5a4e");
  // A signal on the far side before the portal: green above, red below.
  box(.15, 3.4, .15, -3.4, G + 1.7, L - 7, DARK); box(.5, 1.1, .35, -3.4, G + 3.6, L - 7, DARK);
  lamp(.22, .22, .06, -3.4, G + 3.85, L - 7.2, "#57d68d"); lamp(.22, .22, .06, -3.4, G + 3.35, L - 7.2, "#7a2a26");
  // Three cars on the rails, the head one towards the tunnel.
  for (const u of [2.8, 6.8, 10.8]) {
    t(1.8, 1.6, 3.6, 0, G + 1.35, u, WALL); t(1.88, .24, 3.65, 0, G + .75, u, PULS); t(1.9, .2, 3.7, 0, G + 2.25, u, DARK);
    for (const w of [-.91, .91]) for (const du of [-1, 0, 1]) t(.06, .65, .65, w, G + 1.6, u + du, GLASS);
    for (const du of [-1.1, 1.1]) {
      const bogie = t(1.5, .22, .6, 0, G + .45, u + du, DARK);
      for (const side of [-1, 1]) {
        const wheel = new THREE.Mesh(new THREE.CylinderGeometry(.21, .21, .1, 12).rotateZ(Math.PI / 2), bogie.material);
        wheel.position.set(side * .84, G + .47, u + du); wheel.castShadow = wheel.receiveShadow = true; train.add(wheel);
      }
    }
    t(1.05, .16, 1.2, 0, G + .64, u, DARK);
    for (const du of [-.24, .24]) t(.7, .065, .24, 0, G + 2.30, u + du, DARK);
    for (const side of [-1, 1]) {
      t(.045, 1.12, .045, side * .925, G + 1.17, u - 1.4, DARK);
      t(.045, 1.12, .045, side * .925, G + 1.17, u - .7, DARK);
      t(.05, .07, .12, side * .93, G + 1.22, u - .85, GOLD);
    }
  }
  for (const u of [4.8, 8.8]) {
    t(1.45, 1.35, .32, 0, G + 1.34, u, DARK);
    for (const du of [-.1, 0, .1]) for (const side of [-1, 1]) t(.035, 1.36, .025, side * .735, G + 1.34, u + du, DARK);
  }
  t(1.5, .7, .08, 0, G + 1.6, 12.61, GLASS);
  for (const side of [-1, 1]) t(.16, .1, .03, side * .56, G + 1.03, 12.63, "#fff3cb");
  mergeOwned(fixed); mergeOwned(train);
  let building = drawnBuilding(line, look), portal = drawnPortal(line, look); root.add(building, portal);
  root.position.set(line.x, 0, line.z); root.rotation.y = railHeading(line);
  // The head reaches the portal at 85 % of the trip, so the train is in the tunnel when the trip says so.
  const travel = (L - 12.6) / .85;
  return {
    root, train,
    position(progress: number) {
      const s = Math.max(0, Math.min(1, progress)) * travel; train.position.z = s;
      const p = railPoint(line, 6.8 + s); return new THREE.Vector3(p.x, G + 1.4, p.z);
    },
    /** The modelled portal takes the drawn one's place; its geometry and materials stay the model's. */
    usePortal(model: Model) {
      portal.removeFromParent(); disposeDrawn(portal);
      portal = modelPortal(line, model); root.add(portal);
    },
    /** The modelled station building with this city's name takes the drawn one's place, as the portal does. */
    useBuilding(models: Map<string, Model>) {
      const model = models.get("railway-station");
      if (!model) return;
      building.removeFromParent(); disposeDrawn(building);
      building = modelBuilding(line, model, models.get(`station-sign-${city}`)); root.add(building);
    },
  };
}
/**
 * The drawn station building: a long glazed hall with a taller middle, the brand stripe, a clock and the entrance
 * canopy, on the floor slab across the end of the track. Its own materials, freed with it.
 */
function drawnBuilding(line: RailLine, look: SkyLook | null) {
  const group = new THREE.Group(), b = builder(group, look, true), G = GROUND_Y + STATION.floor, side = line.side;
  const box = (across: number, height: number, along: number, w: number, y: number, u: number, color: string) => b(across, height, along, -side * w, y, u, color);
  box(17, 4.8, 8.5, 4, G + 2.4, -5.75, WALL); box(15.6, 3.2, .12, 4, G + 2.3, -10.02, GLASS);
  for (const w of [-4.2, -.2, 3.8, 7.8, 12.2]) box(.32, 4.8, .3, w, G + 2.4, -10.1, WALL);
  box(17.1, .35, 8.6, 4, G + 4.25, -5.75, PULS); box(17.6, .35, 9.1, 4, G + 4.95, -5.75, DARK);
  box(7, 2.8, 7.5, 4, G + 6.2, -5.75, WALL); box(7.6, .3, 8.1, 4, G + 7.75, -5.75, DARK);
  for (const w of [1.65, 6.35]) box(2.3, 1.9, .12, w, G + 6.1, -9.52, GLASS);
  box(1.5, 1.5, .14, 4, G + 6.25, -9.55, "#fff9e2"); box(.12, .62, .06, 4, G + 6.45, -9.64, DARK); box(.5, .12, .06, 4.2, G + 6.25, -9.64, DARK);
  // The canopy's posts stand on the forecourt, in front of the floor slab.
  box(6.5, .2, 2.4, 4, G + 3.05, -11.2, DARK); for (const w of [1.2, 6.8]) box(.14, 2.95 + STATION.floor, .14, w, GROUND_Y + (2.95 + STATION.floor) / 2, -12.2, GOLD);
  box(2.6, 2.2, .14, 4, G + 1.1, -10.1, DARK);
  mergeOwned(group);
  return group;
}
/** The station model's windows as a node material of their own, so night lights them as it does the drawn glass. */
function litWindows(models: Map<string, Model>, look: SkyLook | null) {
  for (const model of models.values()) for (const part of model.parts) {
    const source = part.material as THREE.MeshStandardMaterial;
    if (source.name !== "station-glass") continue;
    const refined = source instanceof THREE.MeshStandardNodeMaterial;
    const material = refined ? source : detailedMaterialCopy(source, look);
    part.material = stationWindows(material);
    if (!refined) source.dispose();
  }
}
/**
 * The modelled station building (frontend/src/pages/city/models/railway-station.glb, prepared by
 * scripts/prepare_railway_station.py): its origin on the ground under its floor, its platform side towards the
 * track, standing on the floor slab across the end of the track; the boards read this city's name.
 */
function modelBuilding(line: RailLine, model: Model, sign: Model | undefined) {
  const group = new THREE.Group();
  group.position.set(-line.side * STATION.middle, GROUND_Y, STATION.building);
  for (const part of [...model.parts, ...(sign?.parts ?? [])]) {
    const mesh = new THREE.Mesh(part.geometry, part.material); mesh.castShadow = part.castShadow; mesh.receiveShadow = true; group.add(mesh);
  }
  return group;
}

/** mergeStatic copies its source geometries; free those originals after batching. */
function mergeOwned(g: THREE.Group) {
  const geometries = new Set<THREE.BufferGeometry>(); g.traverse(o => { if (o instanceof THREE.Mesh) geometries.add(o.geometry); });
  mergeStatic(g); geometries.forEach(v => v.dispose());
}
/** A lamp that shines day and night, in the line's frame (w across, u along). */
function lampAt(group: THREE.Object3D, side: 1 | -1, across: number, height: number, along: number, w: number, y: number, u: number, color: string) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(across, height, along), glow(color)); mesh.position.set(-side * w, y, u); group.add(mesh);
}
/**
 * The drawn portal: piers and lintel round the opening, a lighter frame, a cap; the headwall runs from 3 before the
 * face to 0.6 past it, over the hole in the hill's face, the wing walls step down beside the cutting, and inside
 * dark walls, floor and vault (the hill has no ground in the bore), lamps along both walls and the far end out of
 * sight. Its own materials, freed with it.
 */
function drawnPortal(line: RailLine, look: SkyLook | null) {
  const group = new THREE.Group(), b = builder(group, look), G = GROUND_Y, L = line.length, side = line.side;
  const box = (across: number, height: number, along: number, w: number, y: number, u: number, color: string) => b(across, height, along, -side * w, y, u, color);
  const wall = L - 1.2;
  for (const w of [-4.4, 4.4]) box(4.2, 8.4, 3.6, w, G + 4.2, wall, STONE);
  box(4.6, 2.8, 3.6, 0, G + 7, wall, STONE); box(13.6, .45, 4, 0, G + 8.6, wall, STONE_DARK);
  box(5.4, .5, .3, 0, G + 5.85, L - 3.1, "#ffe0a8"); for (const w of [-2.5, 2.5]) box(.4, 5.6, .3, w, G + 2.8, L - 3.1, "#ffe0a8");
  for (const sign of [-1, 1]) for (const [k, height] of [[0, 6], [1, 4.4], [2, 2.8]]) {
    const u = L - 4.3 - k * 2.7, w = sign * (6.8 + k * .65), piece = box(.8, height, 2.8, w, G + height / 2, u, STONE);
    piece.rotation.y = Math.atan2(sign * side * .65, 2.7);
  }
  for (const w of [-2.45, 2.45]) box(.3, 5.6, 25, w, G + 2.8, L + 9.5, TUNNEL);
  box(5.2, .3, 25, 0, G + 5.75, L + 9.5, TUNNEL); box(5.2, .04, 25, 0, G + .02, L + 9.5, TUNNEL); box(5.2, 5.6, .3, 0, G + 2.8, L + 22, "#142a45");
  for (let u = L + 1.5; u < L + 20; u += 4) for (const w of [-2.26, 2.26]) lampAt(group, side, .1, .22, .6, w, G + 4.2, u, "#ffdf98");
  mergeOwned(group);
  return group;
}
/** Frees the drawn portal: its geometry and its own materials (the lamps' materials are shared). */
function disposeDrawn(group: THREE.Group) {
  const shared = new Set<THREE.Material>(glows.values());
  group.traverse(o => { if (o instanceof THREE.Mesh) { o.geometry.dispose(); if (!shared.has(o.material as THREE.Material)) (o.material as THREE.Material).dispose(); } });
  materialSets.delete(group);
}
/**
 * The modelled portal (frontend/src/pages/city/models/railway-portal.glb, prepared by
 * scripts/prepare_railway_portal.py): built in the line's frame with its origin on the track at the rail top,
 * PORTAL_AT before the hill's face. Under the track inside, a dark floor hides the bore's curved bottom; lamps
 * sit on the bore's walls where a ray from the track meets them.
 */
function modelPortal(line: RailLine, model: Model) {
  const group = new THREE.Group(), place = new THREE.Group(), G = GROUND_Y, L = line.length;
  place.position.set(0, G + .3, L - PORTAL_AT); group.add(place);
  for (const part of model.parts) { const mesh = new THREE.Mesh(part.geometry, part.material); mesh.castShadow = part.castShadow; mesh.receiveShadow = true; place.add(mesh); }
  const floor = new THREE.Mesh(new THREE.BoxGeometry(7.4, .04, 31), surfaceMaterial({ color: TUNNEL, finish: "paint", roughness: .95 }));
  floor.position.set(0, G + .02, L + 12.5); floor.receiveShadow = true; group.add(floor);
  group.updateMatrixWorld(true);
  const ray = new THREE.Raycaster(), parts = place.children, lamps = new THREE.Group();
  for (let u = L + 1.5; u < L + 24; u += 4) for (const side of [-1, 1] as const) {
    ray.set(new THREE.Vector3(0, G + 3.6, u), new THREE.Vector3(side, 0, 0));
    const hit = ray.intersectObjects(parts, false)[0];
    if (hit) lampAt(lamps, -1, .1, .22, .6, side * (hit.distance - .1), G + 3.6, u, "#ffdf98");
  }
  if (lamps.children.length) { mergeOwned(lamps); group.add(lamps); }
  return group;
}

export function createDepartmentWorld(ctx: CityContext, catalogue: Catalogue, onPick: (id: string) => void, onEstate: (pick: EstatePick) => void = () => undefined): DepartmentWorld {
  let active: DepartmentId = "support", sales: ReturnType<typeof salesRoot> | undefined;
  const supportNodes = [...ctx.scene.children].filter(n => !(n instanceof THREE.Light) && !n.userData.sharedEnvironment);
  const supportRoot = new THREE.Group(); supportRoot.name = "support-city";
  supportNodes.forEach(n => supportRoot.add(n)); ctx.scene.add(supportRoot);
  const supportOverlayNodes = [...ctx.overlay.children] as HTMLElement[];
  const supportLine: RailLine = ctx.world.railway ?? RAIL_LINES.x4, supportRail = station(supportLine, "support", skyLook(ctx.scene)); ctx.scene.add(supportRail.root);
  // The tunnel portals' model and the station buildings'; both stations use drawn ones until they arrive, and keep
  // them if they cannot.
  let portalModel: Model | null = null, stationModels: Map<string, Model> | null = null, disposed = false;
  const assetController = new AbortController();
  void loadModels(portalUrl, { signal: assetController.signal }).then(models => {
    const model = models.get("railway-portal") ?? [...models.values()][0];
    if (disposed || !model) { disposeModels(models); return; }
    refineModelSurfaces(models, skyLook(ctx.scene)); portalModel = model; supportRail.usePortal(model); sales?.rail.usePortal(model); ctx.requestShadowUpdate();
  }).catch(() => undefined);
  void loadModels(stationUrl, { signal: assetController.signal }).then(models => {
    if (disposed || !models.has("railway-station")) { disposeModels(models); return; }
    refineModelSurfaces(models, skyLook(ctx.scene)); litWindows(models, skyLook(ctx.scene)); stationModels = models; supportRail.useBuilding(models); sales?.rail.useBuilding(models);
    [supportRail.root, sales?.rail.root].forEach(root => { if (root) illuminate(root); });
    ctx.requestShadowUpdate();
  }).catch(() => undefined);
  const supportTeams = new THREE.Group(); ctx.scene.add(supportTeams);
  const supportLabels = document.createElement("div"), salesLabels = document.createElement("div");
  ctx.overlay.append(supportLabels, salesLabels);
  let config: CityWorld | undefined;
  // District land: the island city's whole mainland (the full map only), the lake city's all round the lake, in plots.
  // A city is cut into 2–5 districts; its land follows the layout its districts' ids name (world/estateGrid.ts), so
  // a past season keeps its own. Each layout's grid is generated once.
  const grids: Partial<Record<DepartmentId, LandGrid>> = {}, layouts: Partial<Record<DepartmentId, number>> = {};
  const generated = new Map<string, LandGrid | null>();
  const gridOf = (city: DepartmentId, world: CityContext["world"], count: number) => {
    const key = `${city}:${count}`;
    if (!generated.has(key)) generated.set(key, landGrid(world, count));
    return generated.get(key) ?? null;
  };
  const layoutOf = (view: CityEstateView | null | undefined) => {
    const first = view?.state.districts[0]?.id;
    return first ? districtLayout(first) : FIRST_LAYOUT;
  };
  const supportGrid = gridOf("support", ctx.world, FIRST_LAYOUT);
  if (supportGrid) { grids.support = supportGrid; layouts.support = FIRST_LAYOUT; }
  const supportLand3d = new THREE.Scene(); supportLand3d.name = "support-districts"; supportRoot.add(supportLand3d);
  const estates: Partial<Record<DepartmentId, Estates>> = {};
  if (grids.support) { estates.support = createEstates({ ...ctx, scene: supportLand3d, overlay: supportLabels }, grids.support, onEstate); estates.support.setCatalogue(catalogue); }
  const views: Partial<Record<DepartmentId, CityEstateView | null>> = {};
  /** Lays a city's land anew when a view comes in another layout: the estates are drawn on the new grid. */
  function relayout(city: DepartmentId, view: CityEstateView | null) {
    const count = layoutOf(view), current = estates[city];
    if (!current || layouts[city] === count) return;
    const context = city === "support" ? { ...ctx, scene: supportLand3d, overlay: supportLabels } : sales?.context;
    const world = city === "support" ? ctx.world : sales?.world;
    const grid = context && world && gridOf(city, world, count);
    if (!context || !grid) return;
    current.dispose();
    const next = createEstates(context, grid, onEstate); next.setCatalogue(catalogue);
    next.setActive(active === city); next.setBuild(build && cityOf(build.district) === city ? build : null);
    estates[city] = next; grids[city] = grid; layouts[city] = count;
    if (city === "sales" && sales) sales.land3d = next;
  }
  let build: CityBuildView | null = null;
  const anchors = { support: new Map<string, THREE.Vector3>(), sales: new Map<string, THREE.Vector3>() };
  const elements = { support: new Map<string, HTMLElement>(), sales: new Map<string, HTMLElement>() };
  let night = false, traffic = true;
  // The lake city's campus offices share one facade material; setNight lights their windows.
  const campusNight = uniform(0), campusMaterial = facadeMaterial(campusNight as unknown as Parameters<typeof facadeMaterial>[0], { seed: float(0), lit: .2, look: skyLook(ctx.scene) });
  function illuminate(root: THREE.Object3D) {
    root.traverse(object => {
      if (!(object instanceof THREE.Mesh)) return;
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of materials) if (material instanceof THREE.MeshStandardNodeMaterial) {
        // Window masks update one uniform on a mode change; ordinary lamps keep their existing switch.
        if (material.userData.windowNight) material.userData.windowNight.value = night ? 1 : 0;
        else if (material.name === "station-glass" || material.color.getHexString() === GLASS.slice(1)) {
          material.emissive.set(night ? "#ffd182" : "#000000"); material.emissiveIntensity = .65;
        }
      }
    });
  }

  function salesRoot() {
    const scene = new THREE.Scene(); scene.name = "sales-city"; ctx.scene.add(scene);
    const frames = new Set<(dt: number, now: number) => void>(), moves = new Set<() => void>(), shadows = new Set<() => void>();
    const world = generateSalesWorld();
    const context: CityContext = { ...ctx, scene, world, overlay: salesLabels, get quality() { return ctx.quality; },
      onFrame(cb) { frames.add(cb); return () => { frames.delete(cb); }; }, onCameraMove(cb) { moves.add(cb); return () => { moves.delete(cb); }; },
      onShadowRedraw(cb) { shadows.add(cb); return () => { shadows.delete(cb); }; } };
    const terrain = createTerrain(context), water = createWater(context), pools = createInstancePools(context, catalogue, world.placements);
    const cars = createTraffic(context); cars.setEnabled(traffic);
    const crowd = createCrowd(context); crowd.setEnabled(traffic); water.setNight(night);
    const campus = new THREE.Group(), teams = new THREE.Group(); scene.add(campus, teams);
    // The campus offices: one facade mesh, its windows lit at night with campusNight.
    const offices = new MeshBuilder();
    SALES_CENTERS.forEach((p, i) => campusOffice(offices, p.x, p.z, i));
    bakeOcclusion(offices, { rays: 16, reach: 5, strength: .62 });
    const campusMesh = new THREE.Mesh(offices.build(1 / WORLD_METRES), campusMaterial);
    campusMesh.castShadow = campusMesh.receiveShadow = true; campusMesh.name = "sales-campus"; campus.add(campusMesh);
    // The hills round the lake city, out as far as the island city's, so the fog hides their edge the same way.
    const hills = createMountains(context, { end: ctx.world.radius * RELIEF_END });
    const rail = station(world.railway ?? RAIL_LINES.sales, "sales", skyLook(ctx.scene)); scene.add(rail.root);
    if (portalModel) rail.usePortal(portalModel);
    if (stationModels) rail.useBuilding(stationModels);
    const count = layoutOf(views.sales), grid = gridOf("sales", world, count)!; grids.sales = grid; layouts.sales = count;
    const land3d = createEstates(context, grid, onEstate); land3d.setCatalogue(catalogue);
    estates.sales = land3d; land3d.set(views.sales ?? null); land3d.setBuild(build && cityOf(build.district) === "sales" ? build : null);
    return { scene, frames, moves, shadows, terrain, water, hills, pools, cars, crowd, campus, teams, rail, land3d, context, world, line: world.railway ?? RAIL_LINES.sales };
  }
  const cityOf = (district: string): DepartmentId => district.startsWith("sales-") ? "sales" : "support";
  /** A label over a place of the city; a team district's in the district's own colour (world/estateGrid.ts). */
  function label(city: DepartmentId, id: string, name: string, status: string, icon: string, colour?: string) {
    let el = elements[city].get(id);
    if (!el) {
      el = document.createElement("button"); (el as HTMLButtonElement).type = "button"; el.className = "c3-label"; el.dataset.worldObject = id;
      el.style.setProperty("--c3-district", colour ?? (city === "sales" ? "#c59437" : "#7965d5"));
      if (colour) el.dataset.team = "";
      const symbol = document.createElement("span"), copy = document.createElement("span"), title = document.createElement("strong"), sub = document.createElement("small");
      symbol.className = "c3-label__icon"; symbol.setAttribute("aria-hidden", "true"); copy.className = "c3-label__text";
      title.className = "c3-label__name"; sub.className = "c3-label__status"; copy.append(title, sub); el.append(symbol, copy);
      el.addEventListener("click", () => onPick(id)); (city === "support" ? supportLabels : salesLabels).append(el); elements[city].set(id, el);
    }
    el.querySelector("strong")!.textContent = name; el.querySelector("small")!.textContent = status; el.querySelector("span")!.textContent = icon;
    el.setAttribute("aria-label", `${name}. ${status}`);
  }
  function configure() {
    if (!config) return;
    for (const c of config.cities) {
      for (const d of c.districts) {
        const centre = grids[c.id]?.centres.find(centre => centre.district === districtNumber(d.id));
        const district = views[c.id]?.state.districts.find(district => district.id === d.id);
        const frame = centre && districtMainFrame(centre, district?.landmark);
        if (!frame || !district?.landmark) { anchors[c.id].delete(d.id); continue; }
        const bounds = landmarkBounds(frame, district.landmark.level);
        anchors[c.id].set(d.id, new THREE.Vector3(bounds.x, bounds.bottom + bounds.height / 2, bounds.z));
      }
      const head = railPoint(c.id === "support" ? supportLine : RAIL_LINES.sales, STATION.building, STATION.middle); anchors[c.id].set("station", new THREE.Vector3(head.x, 9.5, head.z));
      label(c.id, "station", "Вокзал", `Поезд в ${config.cities.find(other => other.id !== c.id)?.name ?? "другой город"}`, "▰");
    }
    [supportTeams, supportRail.root, sales?.campus, sales?.teams, sales?.rail.root].forEach(root => { if (root) illuminate(root); });
  }
  const vector = new THREE.Vector3();
  return {
    show(id) {
      active = id;
      if (id === "sales" && !sales) { sales = salesRoot(); configure(); }
      // Both trains wait at their platforms: the one that just left is back for the next trip (TZ §8.1).
      supportRail.position(0); sales?.rail.position(0);
      supportRoot.visible = id === "support"; supportOverlayNodes.forEach(n => { n.style.display = id !== "support" ? "none" : ""; });
      supportRail.root.visible = supportTeams.visible = id === "support"; supportLabels.hidden = id !== "support";
      salesLabels.hidden = id !== "sales"; if (sales) { sales.scene.visible = id === "sales"; if (id === "sales") sales.pools.update(); }
      estates.support?.setActive(id === "support"); estates.sales?.setActive(id === "sales");
      ctx.requestShadowUpdate();
    },
    setConfig(next) { config = next; configure(); },
    setEstates(city, view) {
      views[city] = view; relayout(city, view); estates[city]?.set(view);
      // The estate system draws the sole main building; these anchors follow its current bounds.
      configure();
    },
    setBuild(view) {
      build = view;
      for (const city of ["support", "sales"] as const) estates[city]?.setBuild(view && cityOf(view.district) === city ? view : null);
    },
    focusEstate: (target, distance, polar) => estates[cityOf(target.district)]?.focus(target, distance, polar) ?? null,
    shadowRedraw() { if (active === "sales" && sales) sales.shadows.forEach(cb => cb()); },
    frame(dt, now, moved) {
      if (active === "sales" && sales) { if (moved) sales.moves.forEach(cb => cb()); sales.frames.forEach(cb => cb(dt, now)); }
      const w = ctx.overlay.clientWidth, h = ctx.overlay.clientHeight;
      for (const [id, el] of elements[active]) {
        const point = anchors[active].get(id); if (!point) { el.style.visibility = "hidden"; continue; }
        vector.copy(point).project(ctx.camera);
        el.style.visibility = vector.z < -1 || vector.z > 1 || Math.abs(vector.x) > 1.2 || Math.abs(vector.y) > 1.2 ? "hidden" : "visible";
        const size = THREE.MathUtils.clamp(78 / ctx.camera.position.distanceTo(point), .4, 1);
        el.style.transform = `translate(${(vector.x + 1) * w / 2}px,${(1 - vector.y) * h / 2}px) translate(-50%,-100%) scale(${size})`;
      }
    },
    point: id => anchors[active].get(id),
    railway: progress => (active === "support" ? supportRail : sales!.rail).position(progress),
    railView() {
      const line = active === "support" ? supportLine : sales?.line ?? RAIL_LINES.sales, back = Math.atan2(-line.dx, -line.dz);
      // Leaving: behind the train on the side away from the station. Arriving: from the hills, over the station to the town.
      return { departure: back - line.side * 1.05, arrival: back + Math.PI + line.side * .45 };
    },
    setNight(value) { night = value; campusNight.value = value ? 1 : 0; sales?.water.setNight(value); [supportTeams, supportRail.root, sales?.campus, sales?.teams, sales?.rail.root].forEach(root => { if (root) illuminate(root); }); },
    setTraffic(value) { traffic = value; sales?.cars.setEnabled(value); sales?.crowd.setEnabled(value); },
    dispose() {
      let campusFreed = false;
      disposed = true; assetController.abort();
      estates.support?.dispose(); estates.sales?.dispose(); supportLand3d.removeFromParent();
      [...supportRoot.children].forEach(n => ctx.scene.add(n)); supportRoot.removeFromParent();
      supportLabels.remove(); salesLabels.remove(); supportRail.root.removeFromParent(); supportTeams.removeFromParent(); disposeTree(supportRail.root); disposeTree(supportTeams);
      if (sales) { sales.crowd.dispose(); sales.cars.dispose(); sales.pools.dispose(); sales.water.dispose(); sales.terrain.dispose(); sales.hills.dispose(); if (disposeTree(sales.campus).has(campusMaterial)) campusFreed = true; disposeTree(sales.teams); disposeTree(sales.rail.root); sales.scene.removeFromParent(); }
      if (!campusFreed) campusMaterial.dispose();
    },
  };
}
