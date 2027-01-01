import { beforeAll, describe, expect, it } from 'vitest';
import { Box3, Color, Group, Mesh, MeshBasicMaterial, BoxGeometry, MeshStandardMaterial, Vector3, type BufferGeometry, type Object3D } from 'three';
// The loader and decoder drei's useGLTF uses, so the test reads the model the way the app does.
import { GLTFLoader, MeshoptDecoder, type GLTF } from 'three-stdlib';
import modelData from '../../../public/models/f1-car.glb?inline';
import { buildModelCar, CAR_MODEL_PARTS, carTemplateFor, measureWheelRadius, prepareCarTemplate, shouldLoadCarModel, type CarTemplate } from './carModel';
import { CAR_MODEL_CREDIT_LINE } from './honesty';
import { buildStandInCar, createStandInParts, disposeStandInParts, OVERLAP_OPACITY, poseWheels, setCarOverlapped, type CarBody } from './standInCar';
import { WHEEL_RADIUS_M, wheelSpinRate } from './wheels';

/** The shipped model's bytes, from the data URL Vite inlines for the test. */
function modelBytes(): Uint8Array {
  const base64 = modelData.slice(modelData.indexOf(',') + 1);
  return Uint8Array.from(atob(base64), character => character.charCodeAt(0));
}

async function loadModel(): Promise<GLTF> {
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(typeof MeshoptDecoder === 'function' ? MeshoptDecoder() : MeshoptDecoder);
  const bytes = modelBytes();
  return new Promise((resolve, reject) => loader.parse(bytes.buffer as ArrayBuffer, '', resolve, reject));
}

const worldBox = (object: Object3D) => { object.updateWorldMatrix(true, true); return new Box3().setFromObject(object); };
/** Front axle to rear axle, from the wheel nodes. */
function wheelbase(car: Pick<CarBody, 'object' | 'spin'>): number {
  car.object.updateMatrixWorld(true);
  const x = car.spin.map(wheel => wheel.getWorldPosition(new Vector3()).x);
  return (x[0] + x[1] - x[2] - x[3]) / 2;
}

let gltf: GLTF;
let template: CarTemplate;
beforeAll(async () => {
  gltf = await loadModel();
  template = prepareCarTemplate(gltf.scene);
});

describe('the shipped car model', () => {
  it('fits the budget: at most 100k triangles and 5 MB', () => {
    let triangles = 0;
    gltf.scene.traverse(child => { if (child instanceof Mesh) triangles += (child.geometry as BufferGeometry).index!.count / 3; });
    expect(triangles).toBeGreaterThan(50_000);
    expect(triangles).toBeLessThanOrEqual(100_000);
    expect(modelBytes().length).toBeLessThanOrEqual(5 * 1024 * 1024);
  });

  it('carries only neutral names, and the credit in its metadata', () => {
    const names: string[] = [];
    gltf.scene.traverse(child => {
      names.push(child.name);
      if (child instanceof Mesh) names.push(...[child.material].flat().map(material => material.name));
    });
    const brands = /ferrari|mclaren|mcl|mercedes|red ?bull|alpine|aston|williams|haas|sauber|alfa|tauri|renault|honda|pirelli|scuderia/i;
    expect(names.filter(name => brands.test(name) || /Mtl|Object_|Sketchfab/.test(name))).toEqual([]);
    expect(gltf.asset.copyright).toContain(CAR_MODEL_CREDIT_LINE);
  });

  it('is in the stand-in car\'s frame: the same 3.6 m wheelbase, facing +x, centred, with its tyres on the ground', () => {
    const model = worldBox(template.scene);
    const parts = createStandInParts();
    const standIn = buildStandInCar(parts, '#ffffff');
    const standInWheelbase = wheelbase(standIn);
    disposeStandInParts(parts);
    // Scaled by its wheelbase (the 2022 maximum, which most cars use); the rest of its size follows.
    expect(wheelbase(buildModelCar(template, '#ffffff'))).toBeCloseTo(3.6, 3);
    expect(standInWheelbase).toBeCloseTo(3.6, 9);
    const size = model.getSize(new Vector3());
    expect(size.x).toBeCloseTo(5.35, 1);
    expect(size.z).toBeCloseTo(2.22, 1);
    expect(size.y).toBeCloseTo(1.13, 1);
    expect(model.getCenter(new Vector3()).x).toBeCloseTo(0, 2);
    expect(Math.abs(model.getCenter(new Vector3()).z)).toBeLessThan(0.02);
    expect(model.min.y).toBeCloseTo(0, 2);
    // The front wing (low) is at +x, the rear wing (high) at -x.
    const body = worldBox(template.scene.getObjectByName('body')!);
    const slice = (x0: number, x1: number) => {
      const box = new Box3();
      template.scene.getObjectByName('body')!.traverse(child => {
        if (!(child instanceof Mesh)) return;
        const position = (child.geometry as BufferGeometry).getAttribute('position');
        const point = new Vector3();
        for (let i = 0; i < position.count; i += 1) {
          point.fromBufferAttribute(position, i).applyMatrix4(child.matrixWorld);
          if (point.x >= x0 && point.x <= x1) box.expandByPoint(point);
        }
      });
      return box;
    };
    expect(slice(body.min.x, body.min.x + 0.4).max.y).toBeGreaterThan(slice(body.max.x - 0.4, body.max.x).max.y + 0.4);
  });
});

describe('model car', () => {
  it('has four wheels centred on their nodes and touching the ground, the front two steering', () => {
    const car = buildModelCar(template, '#ff8000');
    car.object.updateMatrixWorld(true);
    expect(car.spin).toHaveLength(4);
    expect(car.steer).toHaveLength(2);
    const hubs = car.spin.map(wheel => wheel.getWorldPosition(new Vector3()));
    expect(hubs.filter(hub => hub.x > 0)).toHaveLength(2); // front axle ahead of the middle
    expect(hubs.filter(hub => hub.z < 0)).toHaveLength(2); // a left wheel on each axle
    car.spin.forEach((wheel, i) => {
      const box = worldBox(wheel);
      const centre = box.getCenter(new Vector3());
      // The node is the wheel's centre, so it spins on the spot, and the tyre's bottom is on the ground.
      expect(Math.abs(centre.x - hubs[i].x)).toBeLessThan(0.01);
      expect(Math.abs(centre.y - hubs[i].y)).toBeLessThan(0.01);
      expect(box.min.y).toBeLessThan(0.005);
      expect(box.getSize(new Vector3()).y).toBeGreaterThan(0.7);
      // Each axle stands its tyre's rolling radius above the tyre's lowest point.
      expect(Math.abs(hubs[i].y - box.min.y - car.wheelRadius)).toBeLessThan(0.001);
    });
    car.steer.forEach(pivot => expect(car.spin.some(wheel => wheel.parent === pivot)).toBe(true));
    car.dispose();
  });

  it('rolls its wheels forward and steers the front ones left for positive angles', () => {
    const car = buildModelCar(template, '#ff8000');
    poseWheels(car, 0.3, 0.2);
    car.object.updateMatrixWorld(true);
    for (const wheel of car.spin) {
      const top = wheel.localToWorld(new Vector3(0, 0.4, 0));
      expect(top.x - wheel.getWorldPosition(new Vector3()).x).toBeGreaterThan(0);
    }
    for (const pivot of car.steer) expect(new Vector3(1, 0, 0).applyQuaternion(pivot.quaternion).z).toBeLessThan(0);
    const rear = car.spin.filter(wheel => !car.steer.includes(wheel.parent!));
    expect(rear).toHaveLength(2);
    rear.forEach(wheel => expect(wheel.parent!.rotation.y).toBe(0));
    car.dispose();
  });

  it('is painted in its colour with materials of its own, sharing the geometry', () => {
    const first = buildModelCar(template, '#ff8000');
    const second = buildModelCar(template, '#3671c6');
    const paint = (car: typeof first) => car.materials.find(material => material.name === CAR_MODEL_PARTS.paint)!;
    expect(paint(first).color.equals(new Color('#ff8000'))).toBe(true);
    expect(paint(second).color.equals(new Color('#3671c6'))).toBe(true);
    expect(second.materials.some(material => first.materials.includes(material))).toBe(false);
    // Only the paint changes: the tyres stay dark rubber.
    const tyre = first.materials.find(material => material.name === 'tyre-rubber')!;
    expect(tyre.color.getHSL({ h: 0, s: 0, l: 0 }).l).toBeLessThan(0.05);
    const meshes = (car: typeof first) => { const list: Mesh[] = []; car.object.traverse(child => { if (child instanceof Mesh) list.push(child); }); return list; };
    expect(meshes(first).every(mesh => mesh.castShadow)).toBe(true);
    expect(meshes(first).every(mesh => first.materials.includes(mesh.material as MeshStandardMaterial))).toBe(true);
    expect(meshes(first).map(mesh => mesh.geometry)).toEqual(meshes(second).map(mesh => mesh.geometry));
    // The template itself is left as loaded.
    const loaded: MeshStandardMaterial[] = [];
    template.scene.traverse(child => { if (child instanceof Mesh) loaded.push(child.material as MeshStandardMaterial); });
    expect(loaded.some(material => first.materials.includes(material))).toBe(false);
    first.dispose();
    second.dispose();
  });

  it('turns semi-transparent while overlapping and back', () => {
    const car = buildModelCar(template, '#ff8000');
    setCarOverlapped(car, true);
    car.materials.forEach(material => expect(material).toMatchObject({ transparent: true, opacity: OVERLAP_OPACITY, depthWrite: false }));
    setCarOverlapped(car, false);
    car.materials.forEach(material => expect(material).toMatchObject({ transparent: false, opacity: 1, depthWrite: true }));
    car.dispose();
  });
});

describe('wheel spin on the model', () => {
  it('uses the tyre radius measured from the file, not the stand-in\'s', () => {
    // Locked here: regenerating the model with other proportions must update this on purpose.
    expect(template.wheelRadius).toBeGreaterThan(0.38);
    expect(template.wheelRadius).toBeLessThan(0.385);
    expect(template.wheelRadius).toBeCloseTo(measureWheelRadius(template.scene), 9);
    const car = buildModelCar(template, '#ff8000');
    expect(car.wheelRadius).toBe(template.wheelRadius);
    // The tread then moves at the measured speed: ω × r = v.
    expect(wheelSpinRate(180, car.wheelRadius) * car.wheelRadius).toBeCloseTo(50, 9);
    expect(car.wheelRadius).not.toBe(WHEEL_RADIUS_M);
    car.dispose();
  });
});

describe('prepareCarTemplate', () => {
  it('refuses a model without the paint, the wheels or the steering nodes', () => {
    expect(() => prepareCarTemplate(new Group())).toThrow(/no "body-paint" material.*no "wheel-front-left" node/);
    const unlit = new Group();
    unlit.add(new Mesh(new BoxGeometry(), new MeshBasicMaterial({ name: 'body-paint' })));
    expect(() => prepareCarTemplate(unlit)).toThrow(/not a standard material/);
  });

  it('refuses front wheels that are not under their steering nodes', () => {
    const scene = new Group();
    scene.add(new Mesh(new BoxGeometry(), new MeshStandardMaterial({ name: 'body-paint' })));
    for (const name of CAR_MODEL_PARTS.wheels) { const wheel = new Group(); wheel.name = name; scene.add(wheel); }
    expect(() => prepareCarTemplate(scene)).toThrow(/"wheel-front-left" is not under "steer-front-left"/);
  });

  it('refuses tyres that are not a car\'s size', () => {
    const scene = new Group();
    scene.add(new Mesh(new BoxGeometry(), new MeshStandardMaterial({ name: 'body-paint' })));
    for (const name of CAR_MODEL_PARTS.wheels) {
      const wheel = new Group();
      wheel.name = name;
      wheel.position.y = 0.05;
      wheel.add(new Mesh(new BoxGeometry(0.1, 0.1, 0.1), new MeshStandardMaterial()));
      const pivot = Object.entries(CAR_MODEL_PARTS.steering).find(([, front]) => front === name)?.[0];
      if (pivot) { const steer = new Group(); steer.name = pivot; steer.add(wheel); scene.add(steer); } else scene.add(wheel);
    }
    // A 0.1 m box on a hub 0.05 m up: axle 0.05 m above the lowest point.
    expect(measureWheelRadius(scene)).toBeCloseTo(0.05, 6);
    expect(() => prepareCarTemplate(scene)).toThrow(/tyres measure 0\.050 m/);
  });
});

describe('which car is drawn', () => {
  const ready = { status: 'ready', template: { scene: new Group(), wheelRadius: 0.38 } } as const;

  it('draws the model once it has loaded, on a larger screen', () => {
    expect(carTemplateFor(false, ready)).toBe(ready.template);
  });

  it('keeps the stand-in while the model loads and if it fails', () => {
    expect(carTemplateFor(false, { status: 'loading' })).toBeNull();
    expect(carTemplateFor(false, { status: 'failed' })).toBeNull();
  });

  it('keeps the stand-in on phones, which never download the model', () => {
    expect(shouldLoadCarModel(true)).toBe(false);
    expect(shouldLoadCarModel(false)).toBe(true);
    expect(carTemplateFor(true, ready)).toBeNull();
  });
});
