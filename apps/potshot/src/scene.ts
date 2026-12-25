// Draws the big top and everyone in it. The session's x, y and z are centimetres with z up;
// here they are metres with y up.

import {
  AdditiveBlending, AmbientLight, AnimationAction, type AnimationClip, AnimationMixer, BackSide, BoxGeometry, BufferGeometry,
  CapsuleGeometry, Color, CircleGeometry, ConeGeometry, CylinderGeometry, DirectionalLight, DoubleSide, DynamicDrawUsage, Euler, Fog, Group,
  HemisphereLight, InstancedMesh, LoopOnce, Matrix4, Mesh, MeshBasicMaterial, MeshLambertMaterial, MeshStandardMaterial, Object3D,
  PCFShadowMap, PerspectiveCamera, PlaneGeometry, PointLight, Quaternion, Scene, SphereGeometry, type Texture, Vector3, WebGLRenderer,
} from "three";
import { GLTFLoader, type GLTF } from "three/addons/loaders/GLTFLoader.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { clone } from "three/addons/utils/SkeletonUtils.js";
import { type Block, EDGE, EYE, type Point } from "./arena.ts";
import { board, COLOURS, crate, CREAM, GOLD, INK, planks, RED, sawdust, stripes, TEAL, WOOD } from "./paint.ts";

const at = (p: Point) => new Vector3(p.x / 100, p.z / 100, -p.y / 100);
const LEGS = /^(root|pelvis|thigh|calf|foot|ball)/;

/** The part of a clip that moves the legs, or the rest. */
function half(clip: AnimationClip, legs: boolean) {
  const part = clip.clone();
  part.tracks = clip.tracks.filter((t) => LEGS.test(t.name) === legs);
  return part;
}

/** Takes something away that is not shown again, also from the graphics card. */
function toss(thing: Object3D) {
  thing.removeFromParent();
  thing.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    o.geometry.dispose();
    (o.material as MeshStandardMaterial).dispose();
  });
}

interface Pose { at: Point; yaw: number; pitch: number; alive: boolean; safe: boolean }

class Doll {
  readonly group = new Group();
  readonly #mixer: AnimationMixer;
  readonly #acts: Record<"still" | "jog" | "air" | "hold" | "die" | "dance", AnimationAction>;
  readonly #spine?: Object3D;
  readonly #own: (Object3D | MeshStandardMaterial)[];
  #last = new Vector3();
  #jogging = 0;
  #high = 0;
  #down = false;
  #placed = false;

  constructor(model: GLTF, colour: string, scene: Scene) {
    const body = clone(model.scene);
    const main = new MeshStandardMaterial({ color: colour, roughness: 0.55 });
    const joints = new MeshStandardMaterial({ color: INK, roughness: 0.7 });
    body.traverse((o) => {
      if (!(o instanceof Mesh)) return;
      o.castShadow = true;
      o.frustumCulled = false;
      o.material = (o.material as MeshStandardMaterial).name === "M_Main" ? main : joints;
    });
    this.#spine = body.getObjectByName("spine_02");
    this.group.add(body);
    scene.add(this.group);

    this.#mixer = new AnimationMixer(body);
    const clip = (name: string) => model.animations.find((a) => a.name === name)!;
    const act = (c: AnimationClip, weight: number) => {
      const action = this.#mixer.clipAction(c);
      action.setEffectiveWeight(weight).play();
      return action;
    };
    this.#acts = {
      still: act(half(clip("Pistol_Idle_Loop"), true), 1),
      jog: act(half(clip("Jog_Fwd_Loop"), true), 0),
      air: act(half(clip("Jump_Loop"), true), 0),
      hold: act(half(clip("Pistol_Idle_Loop"), false), 1),
      die: act(clip("Death01"), 0),
      dance: act(clip("Dance_Loop"), 0),
    };
    this.#acts.die.setLoop(LoopOnce, 1).clampWhenFinished = true;

    // Put where they belong while the gun is held out, whichever way the bones point.
    this.#mixer.update(0);
    this.group.updateMatrixWorld(true);
    const put = (part: Object3D, bone: string, x: number, y: number, z: number) => {
      const to = body.getObjectByName(bone);
      if (!to) return;
      const from = bone === "hand_r" ? to.getWorldPosition(new Vector3()) : new Vector3();
      part.position.set(x, y, z).add(from);
      // The model looks along z, and these along -z.
      part.rotation.y = Math.PI;
      part.updateMatrixWorld(true);
      to.attach(part);
    };
    const gun = popgun(colour);
    gun.scale.setScalar(1.2);
    put(gun, "hand_r", 0, 0.03, 0.1);
    const target = new Mesh(new CircleGeometry(0.13, 24), new MeshBasicMaterial({ map: bullseye() }));
    put(target, "spine_03", 0, 1.27, -0.215);
    // The body's shape is that of all dolls.
    this.#own = [gun, target, main, joints];
  }

  show(pose: Pose, seconds: number, dancing: boolean) {
    const now = at(pose.at);
    const by = now.clone().sub(this.#last);
    if (!this.#placed || by.length() > 3) by.set(0, 0, 0);
    this.#placed = true;
    this.#last.copy(now);
    this.group.position.copy(now);
    this.group.rotation.y = Math.PI - pose.yaw;
    if (pose.alive === this.#down) {
      this.#down = !pose.alive;
      if (this.#down) this.#acts.die.reset().play();
    }
    const flat = Math.hypot(by.x, by.z) / Math.max(seconds, 0.001);
    const ease = 1 - Math.exp(-seconds * 12);
    this.#jogging += (Math.min(1, flat / 3.5) - this.#jogging) * ease;
    this.#high += ((Math.abs(by.y) / Math.max(seconds, 0.001) > 1.2 ? 1 : 0) - this.#high) * ease;
    const forward = by.x * Math.sin(pose.yaw) - by.z * Math.cos(pose.yaw);
    const { still, jog, air, hold, die, dance } = this.#acts;
    const up = this.#down ? 0 : 1;
    const party = up && dancing ? 1 : 0;
    const legs = up * (1 - party);
    jog.setEffectiveTimeScale(forward < -0.001 ? -1.1 : 1.1);
    jog.setEffectiveWeight(legs * this.#jogging * (1 - this.#high));
    air.setEffectiveWeight(legs * this.#high);
    still.setEffectiveWeight(legs * (1 - this.#jogging) * (1 - this.#high));
    hold.setEffectiveWeight(legs);
    die.setEffectiveWeight(1 - up);
    dance.setEffectiveWeight(party);
    this.#mixer.update(seconds);
    if (this.#spine && legs) this.#spine.rotateX(-pose.pitch * 0.8);
    // Someone who just came back flickers, as nobody can hurt them.
    this.group.visible = !pose.safe || Math.floor(performance.now() / 90) % 2 === 0;
  }

  remove() {
    this.group.removeFromParent();
    this.#mixer.stopAllAction();
    for (const thing of this.#own) thing instanceof Object3D ? toss(thing) : thing.dispose();
  }
}

let bullseyeMap: Texture | undefined;
function bullseye() {
  if (!bullseyeMap) {
    bullseyeMap = board();
    bullseyeMap.repeat.set(0.56, 0.56);
    bullseyeMap.offset.set(0.22, 0.22);
  }
  return bullseyeMap;
}

/** A toy, pointing along -z. */
function popgun(colour: string) {
  const gun = new Group();
  const wood = new MeshStandardMaterial({ color: WOOD, roughness: 0.6 });
  const paint = new MeshStandardMaterial({ color: colour, roughness: 0.35 });
  const brass = new MeshStandardMaterial({ color: GOLD, roughness: 0.3, metalness: 0.45 });
  const add = (shape: BufferGeometry, material: MeshStandardMaterial, x: number, y: number, z: number, turn = 0) => {
    const part = new Mesh(shape, material);
    part.position.set(x, y, z);
    part.rotation.x = turn;
    part.castShadow = true;
    gun.add(part);
  };
  add(new CylinderGeometry(0.019, 0.019, 0.2, 14), brass, 0, 0.055, -0.17, Math.PI / 2);
  add(new CylinderGeometry(0.031, 0.024, 0.045, 14), paint, 0, 0.055, -0.27, -Math.PI / 2);
  add(new RoundedBoxGeometry(0.04, 0.06, 0.17, 3, 0.012), paint, 0, 0.052, -0.02);
  add(new RoundedBoxGeometry(0.034, 0.13, 0.05, 3, 0.012), wood, 0, -0.035, 0.045, 0.28);
  add(new BoxGeometry(0.012, 0.022, 0.012), brass, 0, 0.092, 0.05);
  add(new BoxGeometry(0.008, 0.018, 0.01), brass, 0, 0.088, -0.25);
  add(new BoxGeometry(0.012, 0.04, 0.012), brass, 0, 0.002, -0.015, -0.3);
  return gun;
}

const PAPERS = 700;
const TRACERS = 40;
const TRACER_S = 0.09;

/** The lines that shots leave behind for a moment. */
export class Tracers {
  readonly #scene: Scene;
  readonly #all: { mesh: Mesh<CylinderGeometry, MeshBasicMaterial>; left: number }[] = [];

  constructor(scene: Scene) {
    this.#scene = scene;
  }

  add(from: Vector3, to: Vector3, color: string) {
    // A hidden page hears of shots but never draws, which is when they would go.
    if (this.#all.length >= TRACERS) this.#drop(0);
    const mesh = new Mesh(
      new CylinderGeometry(0.012, 0.012, from.distanceTo(to), 5, 1, true),
      new MeshBasicMaterial({ color, transparent: true, opacity: 0.85, blending: AdditiveBlending, depthWrite: false }),
    );
    mesh.position.copy(from).lerp(to, 0.5);
    mesh.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), to.clone().sub(from).normalize());
    this.#scene.add(mesh);
    this.#all.push({ mesh, left: TRACER_S });
  }

  fade(seconds: number) {
    for (let i = this.#all.length - 1; i >= 0; i--) {
      const t = this.#all[i]!;
      t.left -= seconds;
      t.mesh.material.opacity = Math.max(0, t.left / TRACER_S) * 0.85;
      if (t.left <= 0) this.#drop(i);
    }
  }

  #drop(i: number) {
    const { mesh } = this.#all[i]!;
    this.#all.splice(i, 1);
    mesh.removeFromParent();
    mesh.geometry.dispose();
    mesh.material.dispose();
  }
}

export class Stage {
  readonly camera = new PerspectiveCamera(66, 1, 0.04, 140);
  readonly #scene = new Scene();
  readonly #hands = new Scene();
  readonly #handCamera = new PerspectiveCamera(52, 1, 0.01, 5);
  readonly #renderer: WebGLRenderer;
  readonly #dolls = new Map<number, { doll: Doll; name: string }>();
  readonly #tracers = new Tracers(this.#scene);
  readonly #papers: InstancedMesh;
  readonly #flying: { at: Vector3; by: Vector3; turn: Euler; spin: number; left: number }[] = [];
  readonly #puff: PointLight;
  readonly #bulbs: MeshBasicMaterial[] = [];
  #gun?: Group;
  #model?: GLTF;
  #kick = 0;
  #sway = { x: 0, y: 0 };
  #walked = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.#renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    this.#renderer.shadowMap.enabled = true;
    this.#renderer.shadowMap.type = PCFShadowMap;
    this.#renderer.autoClear = false;
    this.camera.rotation.order = "YXZ";
    this.#scene.background = new Color("#7d2a22");
    this.#scene.fog = new Fog("#a8553a", 38, 95);
    this.#light(this.#scene, true);
    this.#light(this.#hands, false);
    this.#puff = new PointLight("#ffd98a", 0, 9);
    this.#scene.add(this.#puff);
    const paper = new MeshLambertMaterial({ side: DoubleSide });
    this.#papers = new InstancedMesh(new PlaneGeometry(0.07, 0.045), paper, PAPERS);
    this.#papers.instanceMatrix.setUsage(DynamicDrawUsage);
    this.#papers.frustumCulled = false;
    const colours = [...COLOURS, CREAM];
    for (let i = 0; i < PAPERS; i++) this.#papers.setColorAt(i, new Color(colours[i % colours.length]));
    this.#papers.count = 0;
    this.#scene.add(this.#papers);
    this.#tent();
  }

  #light(scene: Scene, shadows: boolean) {
    scene.add(new HemisphereLight("#fff3d8", "#c98a56", 1.7), new AmbientLight("#ffdcb0", 0.45));
    const sun = new DirectionalLight("#ffe9c2", 2.3);
    sun.position.set(12, 26, 9);
    if (shadows) {
      sun.castShadow = true;
      sun.shadow.mapSize.set(2048, 2048);
      const { camera } = sun.shadow;
      camera.left = camera.bottom = -27;
      camera.right = camera.top = 27;
      camera.near = 2;
      camera.far = 62;
      sun.shadow.bias = -0.0004;
      sun.shadow.normalBias = 0.03;
    }
    scene.add(sun);
  }

  /** What is outside the arena, where nobody goes. */
  #tent() {
    const cloth = (a: string, b: string, x: number, y: number) => {
      const map = stripes(a, b);
      map.repeat.set(x, y);
      return new MeshBasicMaterial({ map, side: BackSide, fog: true });
    };
    const wall = new Mesh(new CylinderGeometry(36, 36, 11, 64, 1, true), cloth(RED, CREAM, 24, 1));
    wall.position.y = 5.5;
    const roof = new Mesh(new ConeGeometry(38, 17, 64, 1, true), cloth(CREAM, RED, 24, 1));
    roof.position.y = 19.2;
    const ground = new Mesh(new CircleGeometry(36, 48), new MeshLambertMaterial({ color: "#8a5232" }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.02;
    this.#scene.add(wall, roof, ground);
    for (const [x, z] of [[-24, -24], [24, -24], [-24, 24], [24, 24]] as const) {
      const pole = new Mesh(new CylinderGeometry(0.28, 0.34, 17, 16), new MeshLambertMaterial({ color: GOLD }));
      pole.position.set(x, 8.5, z);
      this.#scene.add(pole);
    }
    // Benches, and lights on strings between the poles.
    const bench = new MeshLambertMaterial({ map: planks() });
    for (let side = 0; side < 4; side++) {
      for (let row = 0; row < 3; row++) {
        const seat = new Mesh(new BoxGeometry(34, 0.7 + row * 0.8, 1.5), bench);
        seat.position.set(0, (0.7 + row * 0.8) / 2, -(21.6 + row * 1.6)).applyAxisAngle(new Vector3(0, 1, 0), (side * Math.PI) / 2);
        seat.rotation.y = (side * Math.PI) / 2;
        this.#scene.add(seat);
      }
    }
    const bulb = new SphereGeometry(0.13, 8, 6);
    for (let i = 0; i < 2; i++) this.#bulbs.push(new MeshBasicMaterial({ color: "#ffe2a0", fog: false }));
    const string = (from: Vector3, to: Vector3) => {
      for (let i = 1; i < 22; i++) {
        const part = i / 22;
        const light = new Mesh(bulb, this.#bulbs[i % 2]);
        light.position.lerpVectors(from, to, part);
        light.position.y -= Math.sin(part * Math.PI) * 3.2;
        this.#scene.add(light);
      }
    };
    const tops = [[-24, -24], [24, -24], [24, 24], [-24, 24]].map(([x, z]) => new Vector3(x, 15, z));
    tops.forEach((top, i) => {
      string(top, tops[(i + 1) % 4]!);
      string(top, new Vector3(0, 19, 0));
    });
  }

  build(blocks: Block[]) {
    const wide = (2 * EDGE) / 100;
    const floor = new Mesh(new PlaneGeometry(wide, wide), new MeshLambertMaterial({ map: sawdust() }));
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    this.#scene.add(floor);
    const maps = { wood: planks(), stripe: stripes(RED, CREAM), crate: crate(), board: board(), drum: stripes(GOLD, TEAL) };
    const solid = (low: Point, high: Point, side: keyof typeof maps, top: keyof typeof maps, metres: number) => {
      const [x, y, z] = [high.x - low.x, high.z - low.z, high.y - low.y].map((v) => v / 100) as [number, number, number];
      const shape = new BoxGeometry(x, y, z);
      // One picture is so many metres wide, on every face; boards and crates show whole ones.
      const uv = shape.getAttribute("uv");
      const whole = side === "crate" || side === "board";
      const size = (face: number): [number, number] => (face < 2 ? [z, y] : face < 4 ? [x, z] : [x, y]);
      for (let i = 0; i < uv.count; i++) {
        const face = Math.floor(i / 4);
        const [u, v] = size(face);
        const flat = face === 2 || face === 3;
        const across = whole && !flat ? Math.max(1, Math.round(u / y)) : u / metres;
        uv.setXY(i, uv.getX(i) * across, uv.getY(i) * (whole && !flat ? 1 : v / metres));
      }
      const face = new MeshLambertMaterial({ map: maps[side] });
      const lid = new MeshLambertMaterial({ map: maps[top] });
      const box = new Mesh(shape, [face, face, lid, lid, face, face]);
      box.position.copy(at({ x: (low.x + high.x) / 2, y: (low.y + high.y) / 2, z: (low.z + high.z) / 2 }));
      box.castShadow = box.receiveShadow = true;
      this.#scene.add(box);
    };
    for (const { low, high } of blocks) {
      const tall = high.z - low.z;
      const [x, y] = [high.x - low.x, high.y - low.y];
      if (tall >= 200) solid(low, high, "board", "wood", 2);
      else if (tall === 110) solid(low, high, "crate", "crate", 2);
      else if (low.z > 0) solid(low, high, "drum", "wood", 1);
      else if (Math.min(x, y) <= 60) solid(low, high, "stripe", "wood", 2);
      else solid(low, high, tall === 160 ? "stripe" : "wood", "wood", 2);
    }
    const [e, t] = [EDGE, EDGE + 30];
    for (const [a, b] of [
      [[-t, e], [t, t]], [[-t, -t], [t, -e]], [[e, -e], [t, e]], [[-t, -e], [-e, e]],
    ] as const) solid({ x: a[0], y: a[1], z: 0 }, { x: b[0], y: b[1], z: 130 }, "stripe", "wood", 2);
  }

  async load() {
    this.#model = await new GLTFLoader().loadAsync("/player.glb");
  }

  /** Gives the player on this page their gun. */
  arm(seat: number) {
    if (this.#gun) toss(this.#gun);
    const gun = popgun(COLOURS[seat]!);
    const sleeve = new MeshStandardMaterial({ color: COLOURS[seat]!, roughness: 0.7 });
    const glove = new MeshStandardMaterial({ color: CREAM, roughness: 0.6 });
    const put = (shape: BufferGeometry, material: MeshStandardMaterial, x: number, y: number, z: number) => {
      const part = new Mesh(shape, material);
      part.position.set(x, y, z);
      gun.add(part);
      return part;
    };
    put(new SphereGeometry(0.034, 18, 14), glove, 0, -0.045, 0.058).scale.set(0.85, 1.15, 0.9);
    for (const y of [-0.02, -0.043, -0.066]) {
      put(new CapsuleGeometry(0.0125, 0.034, 6, 12), glove, 0, y, 0.022 + y * -0.2).rotation.z = Math.PI / 2;
    }
    put(new CapsuleGeometry(0.011, 0.03, 6, 12), glove, -0.024, 0.002, 0.03).rotation.x = Math.PI / 2;
    // From the hand back and down to an elbow out of sight.
    for (const part of [
      put(new CylinderGeometry(0.036, 0.036, 0.03, 18), glove, 0.004, -0.07, 0.1),
      put(new CylinderGeometry(0.031, 0.05, 0.34, 18), sleeve, 0.018, -0.14, 0.255),
    ]) part.rotation.set(-1.15, 0, 0.08);
    this.#gun = gun;
    this.#hands.add(gun);
  }

  /** The screen's part of a shot: kick, flash and tracer. */
  shot(seat: number, from: Point, to: Point, mine: boolean) {
    const start = at(from);
    const end = at(to);
    const way = end.clone().sub(start).normalize();
    start.addScaledVector(way, mine ? 0.5 : 0.7);
    if (mine) {
      this.#kick = 1;
      const right = new Vector3(1, -0.7, 0).applyQuaternion(this.camera.quaternion);
      start.addScaledVector(right, 0.13);
    }
    this.#puff.position.copy(start);
    this.#puff.intensity = 1.6;
    this.#tracers.add(start, end, COLOURS[seat]!);
    this.burst(to, 5, 1.2);
  }

  /** Throws paper about. */
  burst(from: Point, count: number, force: number) {
    for (let i = 0; i < count; i++) {
      if (this.#flying.length >= PAPERS) this.#flying.shift();
      this.#flying.push({
        at: at(from),
        by: new Vector3(Math.random() - 0.5, Math.random() * 0.9, Math.random() - 0.5).multiplyScalar(force * (1.5 + Math.random() * 2)),
        turn: new Euler(Math.random() * 6, Math.random() * 6, 0),
        spin: 4 + Math.random() * 12,
        left: 1 + Math.random() * 1.4,
      });
    }
  }

  /** Puts everyone where they are now. `mine` is the seat the camera sits in, if any. */
  people(all: (Pose & { seat: number; name: string })[], mine: number | undefined, seconds: number, winner?: string) {
    for (const [seat, { doll, name }] of this.#dolls) {
      if (seat !== mine && all.some((p) => p.seat === seat && p.name === name)) continue;
      doll.remove();
      this.#dolls.delete(seat);
    }
    if (!this.#model) return;
    for (const pose of all) {
      if (pose.seat === mine) continue;
      let known = this.#dolls.get(pose.seat);
      if (!known) {
        known = { doll: new Doll(this.#model, COLOURS[pose.seat]!, this.#scene), name: pose.name };
        this.#dolls.set(pose.seat, known);
      }
      known.doll.show(pose, seconds, pose.name === winner);
    }
  }

  /** Looks through someone's eyes. */
  eye(p: Point, yaw: number, pitch: number, height = EYE) {
    this.camera.position.copy(at({ ...p, z: p.z + height }));
    this.camera.rotation.set(pitch, -yaw, 0);
  }

  /** Looks at the middle from afar, slowly going round. */
  circle(seconds: number) {
    const turn = seconds * 0.07;
    this.camera.position.set(Math.sin(turn) * 17, 8.5, Math.cos(turn) * 17);
    this.camera.lookAt(0, 0.5, 0);
  }

  draw(seconds: number, hand?: { speed: number; reloading: number; turned: { x: number; y: number } }) {
    const canvas = this.#renderer.domElement;
    const [w, h] = [canvas.clientWidth, canvas.clientHeight];
    const ratio = Math.min(devicePixelRatio, 1.75);
    if (canvas.width !== Math.floor(w * ratio) || canvas.height !== Math.floor(h * ratio)) {
      this.#renderer.setPixelRatio(ratio);
      this.#renderer.setSize(w, h, false);
      for (const c of [this.camera, this.#handCamera]) {
        c.aspect = w / h;
        c.updateProjectionMatrix();
      }
    }
    const tick = Math.floor(performance.now() / 500) % 2;
    this.#bulbs.forEach((b, i) => b.color.set(i === tick ? "#fff0c0" : "#e79a45"));
    this.#puff.intensity *= Math.exp(-seconds * 30);
    this.#tracers.fade(seconds);
    const place = new Matrix4();
    const turn = new Quaternion();
    const one = new Vector3(1, 1, 1);
    for (let i = this.#flying.length - 1; i >= 0; i--) {
      const f = this.#flying[i]!;
      f.left -= seconds;
      if (f.left <= 0) {
        this.#flying.splice(i, 1);
        continue;
      }
      f.by.y -= 5 * seconds;
      f.by.multiplyScalar(Math.exp(-seconds * 2.2));
      f.at.addScaledVector(f.by, seconds);
      f.at.y = Math.max(0.02, f.at.y);
      f.turn.x += f.spin * seconds;
    }
    this.#flying.forEach((f, i) => this.#papers.setMatrixAt(i, place.compose(f.at, turn.setFromEuler(f.turn), one)));
    this.#papers.count = this.#flying.length;
    this.#papers.instanceMatrix.needsUpdate = true;

    this.#renderer.clear();
    this.#renderer.render(this.#scene, this.camera);
    if (!hand || !this.#gun) return;
    this.#kick *= Math.exp(-seconds * 14);
    this.#walked += hand.speed * seconds;
    const ease = 1 - Math.exp(-seconds * 10);
    this.#sway.x += (Math.max(-0.05, Math.min(0.05, hand.turned.x * 0.35)) - this.#sway.x) * ease;
    this.#sway.y += (Math.max(-0.05, Math.min(0.05, hand.turned.y * 0.35)) - this.#sway.y) * ease;
    const bob = Math.min(1, hand.speed / 5);
    const dip = Math.sin(Math.min(1, hand.reloading) * Math.PI);
    this.#gun.position.set(
      0.15 - this.#sway.x + Math.sin(this.#walked * 1.7) * 0.006 * bob,
      -0.16 - this.#sway.y + Math.abs(Math.cos(this.#walked * 1.7)) * 0.009 * bob - dip * 0.13,
      -0.6 + this.#kick * 0.07,
    );
    this.#gun.rotation.set(this.#kick * 0.24 + dip * 0.8, 0.03 + this.#sway.x, dip * 0.5);
    this.#renderer.clearDepth();
    this.#renderer.render(this.#hands, this.#handCamera);
  }
}
