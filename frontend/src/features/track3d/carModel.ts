// The realistic car (design D10, tasks 7.4/7.5): one unbranded model, cloned per car and painted in the lap's colour.
// The model is public/models/f1-car.glb, made by scripts/prepare-car-model.mjs (credits in public/models/CREDITS.md and
// CAR_MODEL_CREDIT in honesty.ts). Imported only by the 3D scene, so it stays in the lazily loaded chunk.
import { Box3, Mesh, MeshStandardMaterial, Vector3, type Material, type Object3D } from 'three';
import type { CarBody } from './standInCar';

/** Served from frontend/public/models, fetched only when the 3D view draws its cars on a larger screen. */
export const CAR_MODEL_URL = `${import.meta.env.BASE_URL}models/f1-car.glb`;

/**
 * The names scripts/prepare-car-model.mjs gives the model, which the cars rely on. The model is already in the
 * stand-in's frame (metres, facing +x, y up, left towards -z, tyres on y = 0) and has the same 3.6 m wheelbase. Each
 * wheel node sits at its wheel's centre with the axle along its local z; each front wheel and its upright hang from a
 * steering node at the same centre, which turns about its local y.
 */
export const CAR_MODEL_PARTS = {
  paint: 'body-paint',
  wheels: ['wheel-front-left', 'wheel-front-right', 'wheel-rear-left', 'wheel-rear-right'],
  steering: { 'steer-front-left': 'wheel-front-left', 'steer-front-right': 'wheel-front-right' },
} as const;

/** The loaded model, checked once; every car clones its scene. */
export type CarTemplate = {
  scene: Object3D;
  /** The radius its tyres roll on, measured from the file: each axle's height above its tyre's lowest point. */
  wheelRadius: number;
};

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
 * The radius the model's tyres roll on: the mean, over its wheels, of the axle's height above the lowest point of the
 * wheel's own geometry. NaN when a wheel is missing or has no geometry.
 */
export function measureWheelRadius(scene: Object3D): number {
  scene.updateMatrixWorld(true);
  const radii = CAR_MODEL_PARTS.wheels.map(name => {
    const wheel = scene.getObjectByName(name);
    if (!wheel) return Number.NaN;
    const box = new Box3().setFromObject(wheel, true);
    return box.isEmpty() ? Number.NaN : wheel.getWorldPosition(new Vector3()).y - box.min.y;
  });
  return radii.reduce((sum, radius) => sum + radius, 0) / radii.length;
}

/**
 * Checks a loaded model has what the cars need: standard (PBR) materials, one of them the body paint, the four wheel
 * nodes with tyres of a plausible size, and the two steering nodes holding the front wheels. Throws otherwise, and
 * the cars keep the stand-in.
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
  const wheelRadius = problems.length ? Number.NaN : measureWheelRadius(scene);
  if (!problems.length && !(wheelRadius > 0.25 && wheelRadius < 0.5)) problems.push(`its tyres measure ${wheelRadius.toFixed(3)} m, not a car's`);
  if (problems.length) throw new Error(`The car model can't be used: ${problems.join('; ')}.`);
  return { scene, wheelRadius };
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
    wheelRadius: template.wheelRadius,
    materials,
    dispose: () => materials.forEach(material => material.dispose()),
  };
}
