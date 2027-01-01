// Prepares the 3D Track car model, frontend/public/models/f1-car.glb (tasks 7.4 and 7.5 of
// openspec/changes/add-3d-lap-compare), from the glTF of "Formula 1 2022 Car" by luis.adrian.villagrana
// (Sketchfab, CC BY 4.0; see public/models/CREDITS.md):
//
//   npm run car-model -- <path/to/scene.gltf> [output.glb]
//
// The source is only read, as data. The script is written for that one model: it checks the materials it expects and
// stops if anything differs. What it does:
// - turns the car square to its wheels (the source is yawed about 1°), scales it to a 3.6 m wheelbase and puts it in
//   the stand-in car's frame: facing +x, y up, left towards -z, middle of its length at x = 0, tyres touching y = 0;
// - splits the wheel parts, which the source keeps in meshes spanning all four wheels, into four wheels, each under a
//   node at its centre with no mesh of its own (so it spins about its axle, local z); the front wheels and their
//   uprights sit under steering nodes at the same centres (so they turn about the vertical, local y);
// - groups the rest into body, floor, driver and details, with neutral names for every node, mesh and material (some
//   source names hint at team names; none of them is written, and the script stops if one reaches the output);
// - re-colours the tyres as dark rubber, keeps the floor black and gives the bodywork one white material, "body-paint",
//   which the app paints in each lap's colour;
// - drops the unused texture coordinates, then welds, dedups and quantizes, with meshopt compression.
import { mkdirSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Document, Logger, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, meshopt, weld } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';

const frontend = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_OUTPUT = resolve(frontend, 'public', 'models', 'f1-car.glb');

/**
 * Front to rear axle: the 2022 regulations' maximum, which most cars use. The stand-in car (standInCar.ts) and the
 * steering length (wheels.ts) use it too. The model's other proportions follow from it.
 */
const TARGET_WHEELBASE_M = 3.6;
const MAX_TRIANGLES = 100_000;
const MAX_BYTES = 5 * 1024 * 1024;
/** A part counts as inside a wheel when it is this close to the wheel's own outline, in metres. */
const WHEEL_MARGIN_M = 0.005;

/** The source's materials (as named in the source, less their ".001" suffix) and what each one is. */
const SOURCE_ROLES = {
  Livery1Mtl: 'body', // all the bodywork, wings included
  Aero2Mtl: 'floor', // black: floor, suspension and other aero parts, plus the wheel nuts (moved into the wheels)
  Wheeldecal1Mtl: 'tyre', // tread, all four wheels
  Wheeldecal2Mtl: 'tyre', // sidewalls, all four wheels
  Cover1Mtl: 'rim', // wheel covers, all four wheels
  Led1Mtl: 'wheel-mark', // small marks on the wheel covers, all four wheels
  Meshesmesh101Mtl: 'upright', // front brake ducts and uprights, which steer with the wheel
  Rightupperarm1Mtl: 'driver-suit', // the driver's arms
  Righthand1Mtl: 'driver-gloves',
  Meshpart1Mtl: 'steering-wheel',
  Aero1Mtl: 'trim', // a grey panel beside the cockpit
  Part1Mtl: 'rain-light', // rear wing end plate lights
  Meshesmcledgears0011Mtl: 'rain-light', // central rain light
};
/** Split per triangle onto the nearest wheel. */
const WHEEL_ROLES = new Set(['tyre', 'rim', 'wheel-mark']);
/** The tread, which locates the wheels. */
const TREAD_MATERIAL = 'Wheeldecal1Mtl';

const srgb = value => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
const hex = color => [1, 3, 5].map(i => srgb(parseInt(color.slice(i, i + 2), 16) / 255));

/**
 * Output materials. Paint, carbon, tyre and rim use the stand-in car's values, so the two cars look alike; the others
 * keep the source colours. The wheel marks become carbon on the grey rim, so the spin shows.
 */
const MATERIALS = {
  'body-paint': { color: [1, 1, 1], metallic: 0.15, roughness: 0.35 },
  carbon: { color: hex('#1c1d21'), metallic: 0.1, roughness: 0.55 },
  'tyre-rubber': { color: hex('#141414'), metallic: 0, roughness: 0.92 },
  'wheel-rim': { color: hex('#9b9ea4'), metallic: 0.6, roughness: 0.35 },
  'driver-suit': { color: [0.941, 0.941, 0.941], metallic: 0, roughness: 0.8 },
  'driver-gloves': { color: [0.104, 0.109, 0.142], metallic: 0, roughness: 0.8 },
  'steering-wheel': { color: [1, 1, 1], metallic: 0, roughness: 0.6 },
  trim: { color: [0.374, 0.369, 0.384], metallic: 0.1, roughness: 0.6 },
  'rain-light': { color: [1, 0, 0], metallic: 0, roughness: 0.5 },
};
const ROLE_MATERIAL = {
  body: 'body-paint', floor: 'carbon', tyre: 'tyre-rubber', rim: 'wheel-rim', 'wheel-mark': 'carbon', upright: 'carbon',
  'driver-suit': 'driver-suit', 'driver-gloves': 'driver-gloves', 'steering-wheel': 'steering-wheel', trim: 'trim',
  'rain-light': 'rain-light',
};
/** Static groups: each role's parts go into one node and mesh. */
const GROUP_OF_ROLE = {
  body: 'body', floor: 'floor', 'driver-suit': 'driver', 'driver-gloves': 'driver', 'steering-wheel': 'driver',
  trim: 'details', 'rain-light': 'details',
};

const WHEELS = [
  { name: 'front-left', front: true, left: true },
  { name: 'front-right', front: true, left: false },
  { name: 'rear-left', front: false, left: true },
  { name: 'rear-right', front: false, left: false },
];

/** Words that must not appear anywhere in the written file's names. */
const BRANDS = ['ferrari', 'mclaren', 'mcl', 'mercedes', 'red bull', 'redbull', 'alpine', 'aston', 'williams', 'haas',
  'sauber', 'alfa', 'alphatauri', 'tauri', 'renault', 'honda', 'pirelli', 'scuderia'];
/** Source names and name parts that must not reach the written file either. */
const SOURCE_NAME_PARTS = ['Mtl', 'Object_', 'Sketchfab_', 'GLTF_SceneRootNode', 'F1 79'];

const CREDIT = 'This work is based on "Formula 1 2022 Car" (https://sketchfab.com/3d-models/formula-1-2022-car-65dcd974798f4f03be5cdf4f79e228d8) by luis.adrian.villagrana (https://sketchfab.com/luis.adrian.villagrana) licensed under CC-BY-4.0 (http://creativecommons.org/licenses/by/4.0/)';
const CHANGES = 'Converted to GLB, squared to its wheels, scaled to a 3.6 m wheelbase, renamed, re-coloured (white body paint, dark tyres, grey wheel covers), wheels split into four, texture coordinates dropped, welded, quantized and meshopt-compressed.';

function fail(message) {
  console.error(`prepare-car-model: ${message}`);
  process.exit(1);
}

const baseName = name => name.replace(/\.\d+$/, '');
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const normalize = a => { const length = Math.hypot(...a); return [a[0] / length, a[1] / length, a[2] / length]; };
const mean = points => points.reduce((sum, p) => [sum[0] + p[0] / points.length, sum[1] + p[1] / points.length, sum[2] + p[2] / points.length], [0, 0, 0]);
const degrees = radians => (radians * 180) / Math.PI;
const round = (value, digits = 3) => Number(value.toFixed(digits));

/** The 3 × 3 normal matrix (inverse transpose) of a column-major 4 × 4 matrix. */
function normalMatrix(m) {
  const [a, b, c, d, e, f, g, h, i] = [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]];
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  if (Math.abs(det) < 1e-12) fail('a node transform is singular.');
  // Rows of the inverse transpose = cofactors / det.
  return [
    [(e * i - f * h) / det, -(d * i - f * g) / det, (d * h - e * g) / det],
    [-(b * i - c * h) / det, (a * i - c * g) / det, -(a * h - b * g) / det],
    [(b * f - c * e) / det, -(a * f - c * d) / det, (a * e - b * d) / det],
  ];
}

/** Every source triangle in world space, as parts: one per source primitive, tagged with its role. */
function readParts(document) {
  const root = document.getRoot();
  if (root.listTextures().length || root.listSkins().length || root.listAnimations().length) fail('expected no textures, skins or animations: is this the right source file?');
  const found = new Set(root.listMaterials().map(material => baseName(material.getName())));
  const missing = Object.keys(SOURCE_ROLES).filter(name => !found.has(name));
  if (missing.length) fail(`source materials missing: ${missing.join(', ')}. This script is written for "Formula 1 2022 Car" by luis.adrian.villagrana.`);

  const parts = [];
  for (const node of root.listNodes()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    const matrix = node.getWorldMatrix();
    const normals = normalMatrix(matrix);
    for (const primitive of mesh.listPrimitives()) {
      const source = baseName(primitive.getMaterial()?.getName() ?? '');
      const role = SOURCE_ROLES[source];
      if (!role) fail(`unexpected source material "${source}".`);
      if (primitive.getMode() !== 4 || !primitive.getIndices()) fail('expected indexed triangles only.');
      const position = primitive.getAttribute('POSITION');
      const normal = primitive.getAttribute('NORMAL');
      if (!normal) fail('expected vertex normals.');
      const count = position.getCount();
      const positions = new Float64Array(count * 3);
      const outNormals = new Float64Array(count * 3);
      const p = [0, 0, 0], n = [0, 0, 0];
      for (let i = 0; i < count; i += 1) {
        position.getElement(i, p);
        normal.getElement(i, n);
        for (let k = 0; k < 3; k += 1) {
          positions[i * 3 + k] = matrix[k] * p[0] + matrix[4 + k] * p[1] + matrix[8 + k] * p[2] + matrix[12 + k];
          outNormals[i * 3 + k] = normals[k][0] * n[0] + normals[k][1] * n[1] + normals[k][2] * n[2];
        }
        const unit = normalize([outNormals[i * 3], outNormals[i * 3 + 1], outNormals[i * 3 + 2]]);
        outNormals.set(unit, i * 3);
      }
      parts.push({ source, role, positions, normals: outNormals, indices: Uint32Array.from(primitive.getIndices().getArray()) });
    }
  }
  return parts;
}

const vertex = (part, index) => [part.positions[index * 3], part.positions[index * 3 + 1], part.positions[index * 3 + 2]];
const triangleCount = part => part.indices.length / 3;
const centroid = (part, t) => mean([0, 1, 2].map(k => vertex(part, part.indices[t * 3 + k])));

/** The bounding box of some vertices of a part. */
function boundsOf(points) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const p of points) for (let k = 0; k < 3; k += 1) { min[k] = Math.min(min[k], p[k]); max[k] = Math.max(max[k], p[k]); }
  return { min, max, centre: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2] };
}

/**
 * The four wheel centres, from the tread: its triangles fall into four groups (front/rear, left/right) that must be
 * well apart; each group's bounding-box centre is the wheel's centre. Source frame: x forward, y up, z to the right.
 */
function locateWheels(parts) {
  const tread = parts.filter(part => part.source === TREAD_MATERIAL);
  const all = tread.flatMap(part => Array.from({ length: triangleCount(part) }, (_, t) => centroid(part, t)));
  const middle = boundsOf(all).centre;
  const groups = WHEELS.map(() => []);
  for (const part of tread) {
    for (let t = 0; t < triangleCount(part); t += 1) {
      const c = centroid(part, t);
      const index = WHEELS.findIndex(wheel => (c[0] > middle[0]) === wheel.front && (c[2] < middle[2]) === wheel.left);
      for (let k = 0; k < 3; k += 1) groups[index].push(vertex(part, part.indices[t * 3 + k]));
    }
  }
  const boxes = groups.map((points, i) => {
    if (points.length < 300) fail(`the ${WHEELS[i].name} wheel's tread has too few triangles (${points.length / 3}).`);
    return boundsOf(points);
  });
  // Front and rear, left and right must be well apart (they are about 10 and 5 source units apart).
  const gapX = Math.min(boxes[0].min[0], boxes[1].min[0]) - Math.max(boxes[2].max[0], boxes[3].max[0]);
  const gapZ = Math.min(boxes[1].min[2], boxes[3].min[2]) - Math.max(boxes[0].max[2], boxes[2].max[2]);
  if (gapX < 1 || gapZ < 1) fail(`the four wheels are not clearly apart (gaps ${gapX.toFixed(2)} and ${gapZ.toFixed(2)}).`);
  return boxes.map(box => box.centre);
}

/** A frame square to the wheels: x from the rear axle to the front, z from left to right, y up; origin between them. */
function wheelFrame(centres) {
  const [fl, fr, rl, rr] = centres;
  const forward = normalize(sub(mean([fl, fr]), mean([rl, rr])));
  const right = normalize(sub(mean([fr, rr]), mean([fl, rl])));
  const up = normalize(cross(right, forward));
  const across = cross(forward, up);
  return { rows: [forward, up, across], origin: mean(centres), forward, across };
}

/** Rotates every part into the frame, scales it to TARGET_WHEELBASE_M and moves it onto the ground (in place). */
function align(parts, centres) {
  const frame = wheelFrame(centres);
  const rotate = p => frame.rows.map(row => dot(row, p));
  for (const part of parts) {
    for (let i = 0; i < part.positions.length; i += 3) {
      part.positions.set(rotate(sub([part.positions[i], part.positions[i + 1], part.positions[i + 2]], frame.origin)), i);
      part.normals.set(rotate([part.normals[i], part.normals[i + 1], part.normals[i + 2]]), i);
    }
  }
  const everything = boundsOf(parts.flatMap(part => Array.from({ length: part.positions.length / 3 }, (_, i) => vertex(part, i))));
  const [fl, fr, rl, rr] = centres.map(c => rotate(sub(c, frame.origin)));
  const scale = TARGET_WHEELBASE_M / ((fl[0] + fr[0] - rl[0] - rr[0]) / 2);
  const tyres = parts.filter(part => part.role === 'tyre');
  let lowest = Infinity;
  for (const part of tyres) for (let i = 1; i < part.positions.length; i += 3) lowest = Math.min(lowest, part.positions[i]);
  // Middle of the length at x = 0, tyres on y = 0; z = 0 is already midway between the left and right wheels.
  const shift = [-(everything.min[0] + everything.max[0]) / 2, -lowest, 0];
  const place = p => [(p[0] + shift[0]) * scale, (p[1] + shift[1]) * scale, (p[2] + shift[2]) * scale];
  for (const part of parts) for (let i = 0; i < part.positions.length; i += 3) part.positions.set(place(vertex(part, i / 3)), i);
  return {
    scale,
    yawDeg: degrees(Math.atan2(frame.forward[2], frame.forward[0])),
    pitchDeg: degrees(Math.asin(frame.forward[1])),
    rollDeg: degrees(Math.asin(frame.across[1])),
    centres: centres.map(c => place(rotate(sub(c, frame.origin)))),
  };
}

/** Connected groups of triangles (sharing a vertex position) in a part, as lists of triangle indices. */
function components(part) {
  const count = part.positions.length / 3;
  const parent = Int32Array.from({ length: count }, (_, i) => i);
  const find = a => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  const union = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[a] = b; };
  const seen = new Map();
  for (let i = 0; i < count; i += 1) {
    const key = `${Math.round(part.positions[i * 3] * 1e6)},${Math.round(part.positions[i * 3 + 1] * 1e6)},${Math.round(part.positions[i * 3 + 2] * 1e6)}`;
    if (seen.has(key)) union(i, seen.get(key)); else seen.set(key, i);
  }
  for (let t = 0; t < triangleCount(part); t += 1) { union(part.indices[t * 3], part.indices[t * 3 + 1]); union(part.indices[t * 3 + 1], part.indices[t * 3 + 2]); }
  const groups = new Map();
  for (let t = 0; t < triangleCount(part); t += 1) {
    const rootIndex = find(part.indices[t * 3]);
    if (!groups.has(rootIndex)) groups.set(rootIndex, []);
    groups.get(rootIndex).push(t);
  }
  return [...groups.values()];
}

const trianglePoints = (part, triangles) => triangles.flatMap(t => [0, 1, 2].map(k => vertex(part, part.indices[t * 3 + k])));
const nearest = (point, centres, allowed = centres.map((_, i) => i)) => allowed.reduce((best, i) => (Math.hypot(...sub(point, centres[i])) < Math.hypot(...sub(point, centres[best])) ? i : best), allowed[0]);

/**
 * Sorts every triangle into a wheel (by index) or a static group. Wheel parts go to the nearest wheel centre,
 * triangle by triangle, and must lie within it; uprights go to the nearest front wheel, by connected piece; pieces of
 * other parts that lie entirely inside a wheel (the wheel nuts) move into it.
 */
function assign(parts, centres) {
  const front = WHEELS.map((wheel, i) => (wheel.front ? i : -1)).filter(i => i >= 0);
  const out = { wheels: WHEELS.map(() => []), uprights: WHEELS.map(() => []), groups: new Map(), moved: [] };
  const add = (list, part, triangles) => { if (triangles.length) list.push({ part, triangles }); };

  // Wheel parts, and each wheel's outline: radius about its axle (z), extent along it, and lowest point.
  const outline = WHEELS.map(() => ({ radius: 0, zMin: Infinity, zMax: -Infinity, bottom: Infinity }));
  for (const part of parts.filter(p => WHEEL_ROLES.has(p.role))) {
    const split = WHEELS.map(() => []);
    for (let t = 0; t < triangleCount(part); t += 1) split[nearest(centroid(part, t), centres)].push(t);
    split.forEach((triangles, i) => {
      for (const p of trianglePoints(part, triangles)) {
        const d = sub(p, centres[i]);
        outline[i].radius = Math.max(outline[i].radius, Math.hypot(d[0], d[1]));
        outline[i].zMin = Math.min(outline[i].zMin, p[2]);
        outline[i].zMax = Math.max(outline[i].zMax, p[2]);
        outline[i].bottom = Math.min(outline[i].bottom, p[1]);
      }
      add(out.wheels[i], part, triangles);
    });
  }
  for (const [i, wheel] of outline.entries()) {
    // About 0.4 m and 0.5 m here; a wrong split would reach across the car.
    if (wheel.radius > 0.6 || wheel.zMax - wheel.zMin > 0.8) fail(`the ${WHEELS[i].name} wheel came out too big (radius ${wheel.radius.toFixed(3)} m, width ${(wheel.zMax - wheel.zMin).toFixed(3)} m).`);
  }
  const insideWheel = points => outline.findIndex((wheel, i) => points.every(p => {
    const d = sub(p, centres[i]);
    return Math.hypot(d[0], d[1]) <= wheel.radius + WHEEL_MARGIN_M && p[2] >= wheel.zMin - WHEEL_MARGIN_M && p[2] <= wheel.zMax + WHEEL_MARGIN_M;
  }));

  for (const part of parts.filter(p => !WHEEL_ROLES.has(p.role))) {
    if (part.role === 'upright') {
      for (const piece of components(part)) {
        const points = trianglePoints(part, piece);
        const centre = boundsOf(points).centre;
        const wheel = nearest(centre, centres, front);
        if (nearest(centre, centres) !== wheel || Math.hypot(...sub(centre, centres[wheel])) > 0.6) fail('an upright piece is not beside a front wheel.');
        add(out.uprights[wheel], part, piece);
      }
      continue;
    }
    const group = GROUP_OF_ROLE[part.role];
    if (!out.groups.has(group)) out.groups.set(group, []);
    const stays = [];
    for (const piece of components(part)) {
      const wheel = insideWheel(trianglePoints(part, piece));
      if (wheel < 0) { stays.push(...piece); continue; }
      add(out.wheels[wheel], part, piece);
      out.moved.push({ role: part.role, wheel: WHEELS[wheel].name, triangles: piece.length });
    }
    add(out.groups.get(group), part, stays.sort((a, b) => a - b));
  }
  return { ...out, outline };
}

/** Adds a mesh made of the given triangles, one primitive per material, positioned relative to `origin`. */
function buildMesh(document, buffer, materials, name, pieces, origin = [0, 0, 0]) {
  const mesh = document.createMesh(name);
  const byMaterial = new Map();
  for (const piece of pieces) {
    const material = ROLE_MATERIAL[piece.part.role];
    if (!byMaterial.has(material)) byMaterial.set(material, []);
    byMaterial.get(material).push(piece);
  }
  for (const [material, list] of [...byMaterial.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const positions = [], normals = [], indices = [];
    for (const { part, triangles } of list) {
      const remap = new Map();
      for (const t of triangles) {
        for (let k = 0; k < 3; k += 1) {
          const index = part.indices[t * 3 + k];
          if (!remap.has(index)) {
            remap.set(index, positions.length / 3);
            positions.push(part.positions[index * 3] - origin[0], part.positions[index * 3 + 1] - origin[1], part.positions[index * 3 + 2] - origin[2]);
            normals.push(part.normals[index * 3], part.normals[index * 3 + 1], part.normals[index * 3 + 2]);
          }
          indices.push(remap.get(index));
        }
      }
    }
    const primitive = document.createPrimitive()
      .setAttribute('POSITION', document.createAccessor().setType('VEC3').setArray(new Float32Array(positions)).setBuffer(buffer))
      .setAttribute('NORMAL', document.createAccessor().setType('VEC3').setArray(new Float32Array(normals)).setBuffer(buffer))
      .setIndices(document.createAccessor().setType('SCALAR').setArray(new Uint32Array(indices)).setBuffer(buffer))
      .setMaterial(materials[material]);
    mesh.addPrimitive(primitive);
  }
  if (!mesh.listPrimitives().length) fail(`nothing went into "${name}".`);
  return mesh;
}

/** The output document: neutral names only, static groups at the origin, wheels under nodes at their centres. */
function buildDocument(assigned, centres) {
  const document = new Document().setLogger(new Logger(Logger.Verbosity.WARN));
  const buffer = document.createBuffer('car');
  const materials = Object.fromEntries(Object.entries(MATERIALS).map(([name, { color, metallic, roughness }]) => [name,
    document.createMaterial(name).setBaseColorFactor([...color, 1]).setMetallicFactor(metallic).setRoughnessFactor(roughness).setDoubleSided(true)]));
  const car = document.createNode('car');
  for (const group of ['body', 'floor', 'driver', 'details']) {
    car.addChild(document.createNode(group).setMesh(buildMesh(document, buffer, materials, group, assigned.groups.get(group))));
  }
  WHEELS.forEach((wheel, i) => {
    const centre = centres[i];
    // The spinning node has no mesh: quantization moves a mesh's node, which would move the axle.
    const spin = document.createNode(`wheel-${wheel.name}`)
      .addChild(document.createNode(`wheel-${wheel.name}-parts`).setMesh(buildMesh(document, buffer, materials, `wheel-${wheel.name}`, assigned.wheels[i], centre)));
    if (!wheel.front) { car.addChild(spin.setTranslation(centre)); return; }
    const steer = document.createNode(`steer-${wheel.name}`).setTranslation(centre).addChild(spin)
      .addChild(document.createNode(`upright-${wheel.name}`).setMesh(buildMesh(document, buffer, materials, `upright-${wheel.name}`, assigned.uprights[i], centre)));
    car.addChild(steer);
  });
  document.createScene('car').addChild(car);
  document.getRoot().setDefaultScene(document.getRoot().listScenes()[0]);
  const asset = document.getRoot().getAsset();
  asset.copyright = `${CREDIT}. ${CHANGES}`;
  asset.extras = {
    title: 'Formula 1 2022 Car',
    author: 'luis.adrian.villagrana (https://sketchfab.com/luis.adrian.villagrana)',
    source: 'https://sketchfab.com/3d-models/formula-1-2022-car-65dcd974798f4f03be5cdf4f79e228d8',
    license: 'CC-BY-4.0 (http://creativecommons.org/licenses/by/4.0/)',
    changes: CHANGES,
  };
  return document;
}

function countTriangles(document) {
  return document.getRoot().listMeshes().flatMap(mesh => mesh.listPrimitives()).reduce((sum, primitive) => sum + primitive.getIndices().getCount() / 3, 0);
}

async function main() {
  const [input, output = DEFAULT_OUTPUT] = process.argv.slice(2);
  if (!input) fail('usage: npm run car-model -- <path/to/scene.gltf> [output.glb]');
  await MeshoptEncoder.ready;
  await MeshoptDecoder.ready;
  const io = new NodeIO().setLogger(new Logger(Logger.Verbosity.WARN)).registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder });

  const source = await io.read(resolve(input));
  const parts = readParts(source);
  const sourceTriangles = parts.reduce((sum, part) => sum + triangleCount(part), 0);
  const placement = align(parts, locateWheels(parts));
  const assigned = assign(parts, placement.centres);

  const document = buildDocument(assigned, placement.centres);
  const triangles = countTriangles(document);
  if (triangles !== sourceTriangles) fail(`lost triangles while splitting (${sourceTriangles} → ${triangles}).`);
  if (triangles > MAX_TRIANGLES) fail(`${triangles} triangles, more than ${MAX_TRIANGLES}.`);
  await document.transform(dedup({ keepUniqueNames: true }), weld(), meshopt({ encoder: MeshoptEncoder, level: 'high' }));
  mkdirSync(dirname(resolve(output)), { recursive: true });
  await io.write(output, document);

  // Check what was written, read back through the decoder.
  const bytes = statSync(output).size;
  const written = await io.read(output);
  const root = written.getRoot();
  const names = [
    ...root.listScenes(), ...root.listNodes(), ...root.listMeshes(), ...root.listMaterials(), ...root.listAccessors(), ...root.listBuffers(),
  ].map(property => property.getName());
  const leaked = names.filter(name => BRANDS.some(word => name.toLowerCase().includes(word)) || SOURCE_NAME_PARTS.some(part => name.includes(part)));
  if (leaked.length) fail(`names from the source reached the output: ${leaked.join(', ')}.`);
  if (bytes > MAX_BYTES) fail(`${(bytes / 1024 / 1024).toFixed(2)} MB, more than 5 MB.`);
  if (countTriangles(written) !== triangles) fail('the written file has a different triangle count.');

  const everything = parts.flatMap(part => Array.from({ length: part.positions.length / 3 }, (_, i) => vertex(part, i)));
  const size = boundsOf(everything);
  const [fl, fr, rl, rr] = placement.centres;
  const report = {
    output,
    bytes,
    triangles,
    materials: root.listMaterials().map(material => material.getName()),
    nodes: root.listNodes().map(node => node.getName()),
    corrections: { yawDeg: round(placement.yawDeg, 3), pitchDeg: round(placement.pitchDeg, 3), rollDeg: round(placement.rollDeg, 3), scale: round(placement.scale, 5) },
    sizeM: { length: round(size.max[0] - size.min[0]), width: round(size.max[2] - size.min[2]), height: round(size.max[1] - size.min[1]), lowestY: round(size.min[1], 4) },
    wheels: Object.fromEntries(WHEELS.map((wheel, i) => [wheel.name, {
      centre: placement.centres[i].map(value => round(value)), radius: round(assigned.outline[i].radius), width: round(assigned.outline[i].zMax - assigned.outline[i].zMin),
      // Axle height above the tyre's lowest point: the radius it rolls on, which sets the wheel spin.
      rollingRadius: round(placement.centres[i][1] - assigned.outline[i].bottom, 4),
      triangles: assigned.wheels[i].reduce((sum, piece) => sum + piece.triangles.length, 0) + assigned.uprights[i].reduce((sum, piece) => sum + piece.triangles.length, 0),
    }])),
    wheelbaseM: round((fl[0] + fr[0] - rl[0] - rr[0]) / 2),
    trackM: { front: round(fr[2] - fl[2]), rear: round(rr[2] - rl[2]) },
    groups: Object.fromEntries([...assigned.groups.entries()].map(([group, pieces]) => [group, pieces.reduce((sum, piece) => sum + piece.triangles.length, 0)])),
    movedIntoWheels: assigned.moved.reduce((summary, { role, wheel, triangles: count }) => {
      const key = `${role} → ${wheel}`;
      summary[key] = (summary[key] ?? 0) + count;
      return summary;
    }, {}),
  };
  console.log(JSON.stringify(report, null, 2));
}

await main();
