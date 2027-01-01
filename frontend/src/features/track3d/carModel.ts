// The realistic car (design D10, tasks 7.4/7.5): one unbranded model, cloned per car and painted in the lap's colour.
// The model is public/models/f1-car.glb, made by scripts/prepare-car-model.mjs (credits in public/models/CREDITS.md and
// CAR_MODEL_CREDIT in honesty.ts). Imported only by the 3D scene, so it stays in the lazily loaded chunk.
import { Mesh, MeshStandardMaterial, type Material, type Object3D } from 'three';
import type { CarBody } from './standInCar';

/** Served from frontend/public/models, fetched only when the 3D view draws its cars on a larger screen. */
export const CAR_MODEL_URL = `${import.meta.env.BASE_URL}models/f1-car.glb`;

/**
 * The names scripts/prepare-car-model.mjs gives the model, which the cars rely on. The model is already in the
 * stand-in's frame (metres, facing +x, y up, left towards -z, tyres on y = 0). Each wheel node sits at its wheel's
 * centre with the axle along its local z; each front wheel and its upright hang from a steering node at the same
 * centre, which turns about its local y.
 */
export const CAR_MODEL_PARTS = {
  paint: 'body-paint',
  wheels: ['wheel-front-left', 'wheel-front-right', 'wheel-rear-left', 'wheel-rear-right'],
  steering: { 'steer-front-left': 'wheel-front-left', 'steer-front-right': 'wheel-front-right' },
} as const;

/** The loaded model, checked once; every car clones its scene. */
export type CarTemplate = { scene: Object3D };

/** Where loading the model stands. Cars use the stand-in until it is ready. */
export type CarModelState = { status: 'loading' } | { status: 'ready'; template: CarTemplate } | { status: 'failed' };

/** Phones never download the model: they keep the stand-in (spec: "Performance on computers and phones"). */
export const shouldLoadCarModel = (phone: boolean): boolean => !phone;

/** The model the cars are built from, or null for the stand-in: while the model loads, if it failed, and on phones. */
export function carTemplateFor(phone: boolean, state: CarModelState): CarTemplate | null {
  return shouldLoadCarModel(phone) && state.status === 'ready' ? state.template : null;
}

function materialsOf(mesh: Mesh): Material[] {
  return Array.isArray(mesh.material) ? mesh.material : [mesh.material];
}

/**
 * Checks a loaded model has what the cars need: standard (PBR) materials, one of them the body paint, the four wheel
 * nodes and the two steering nodes holding the front wheels. Throws otherwise, and the cars keep the stand-in.
 */
export function prepareCarTemplate(scene: Object3D): CarTemplate {
  const problems: string[] = [];
  let painted = false;
  scene.traverse(child => {
    if (!(child instanceof Mesh)) return;
    for (const material of materialsOf(child)) {
      if (!(material instanceof MeshStandardMaterial)) problems.push(`material "${material.name}" is not a standard material`);
      else if (material.name === CAR_MODEL_PARTS.paint) painted = true;
    }
  });
  if (!painted) problems.push(`no "${CAR_MODEL_PARTS.paint}" material`);
  for (const name of CAR_MODEL_PARTS.wheels) if (!scene.getObjectByName(name)) problems.push(`no "${name}" node`);
  for (const [pivot, wheel] of Object.entries(CAR_MODEL_PARTS.steering)) {
    if (scene.getObjectByName(wheel)?.parent?.name !== pivot) problems.push(`"${wheel}" is not under "${pivot}"`);
  }
  if (problems.length) throw new Error(`The car model can't be used: ${problems.join('; ')}.`);
  return { scene };
}

/**
 * A car built from the model and painted `color`: its own copy of the node tree and of every material (so it can turn
 * semi-transparent alone), sharing the geometry with the other cars. Its wheels follow `poseWheels` like the stand-in's.
 */
export function buildModelCar(template: CarTemplate, color: string, castShadow = true): CarBody {
  const object = template.scene.clone(true);
  object.name = 'model-car';
  const copies = new Map<Material, MeshStandardMaterial>();
  const own = (material: Material) => {
    let copy = copies.get(material);
    if (!copy) {
      copy = (material as MeshStandardMaterial).clone();
      if (copy.name === CAR_MODEL_PARTS.paint) copy.color.set(color);
      copies.set(material, copy);
    }
    return copy;
  };
  object.traverse(child => {
    if (!(child instanceof Mesh)) return;
    child.castShadow = castShadow;
    child.material = Array.isArray(child.material) ? child.material.map(own) : own(child.material);
  });
  const node = (name: string) => {
    const found = object.getObjectByName(name);
    if (!found) throw new Error(`The car model has no "${name}" node.`);
    return found;
  };
  const materials = [...copies.values()];
  return {
    object,
    spin: CAR_MODEL_PARTS.wheels.map(node),
    steer: Object.keys(CAR_MODEL_PARTS.steering).map(node),
    materials,
    dispose: () => materials.forEach(material => material.dispose()),
  };
}
