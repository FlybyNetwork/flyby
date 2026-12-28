import { shoreAiming } from "../anim/swimDraw.ts";
import { createActiveViews } from "./infimaViewActive.ts";
import { keptFits, watchedGun } from "./keptFits.ts";
import { playLibrary } from "./armouryRuntime.ts";
import { loadRetry } from "./loadRetry.ts";
import { scoreBoard } from "./scoreBoard.ts";
import { matchSummary, summaryOf, summaryOrder } from "./matchSummary.ts";
import {
  cameBackTo,
  type Finished,
  finishedFor,
  finishedKeeper,
  keepFinished,
  lostView,
  playedAt,
  showFinished,
} from "./finishedMatch.ts";
import { sawInPlay, seenInPlay } from "../net/scoreboard.ts";
import { built } from "../errors.ts";
import { TICK_RATE, ZONES } from "../net/protocol.ts";
import { partKits, PLAY_DRAWN, PLAY_FILES, playView, warmGuns, warmOwn } from "./playGuns.ts";
import * as THREE from "three/webgpu";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { WeaponLoader } from "./armouryTextures.ts";
import { loadClips } from "../anim/clips.ts";
import { Locomotion } from "../anim/locomotion.ts";
import { dropIdleBones, trimSkins } from "../anim/skin.ts";
import type { Box, Capsule, MoveInput, MoveState, Stance, World } from "../sim/types.ts";
import { YARD_LADDERS } from "../sim/world.ts";
import { TICK, TRAVERSAL_CLIPS, eyeHeight } from "../sim/numbers.ts";
import { STARTING_ROUNDS, WEAPONS, weaponById, reloadLength, type Fitted } from "../sim/weapons.ts";
import type { TerrainSpec } from "../sim/terrain.ts";
import type { SimExports } from "../../rules/js/sim-wasm.ts";
import wasmUrl from "../../rules/rules.wasm?url";
import {
  adsOf,
  autoFires,
  autoReloads,
  gunBusy,
  pressKept,
  fireModeShown,
  switchWatch,
  bodyY,
  fittedDef,
  cameraEye,
  checkWasm,
  loweredOf,
  playerSim,
  reloadCut,
  type PlaySim,
  type TickAsk,
} from "./playerSim.ts";
import { live } from "../core/live.ts";
import { DOCK_PAD, SEA, treading } from "../sim/island.ts";
import { paved } from "../sim/dock.ts";
import { fetchSoundsEarly, Sfx } from "../audio/sfx.ts";
import { OnlineCues, uiSounds } from "../audio/cues.ts";
import { keepMixed } from "../audio/mix.ts";
import { trackOf, withSting } from "../audio/music.ts";
import { placesOf } from "../audio/ambience.ts";
import { Feet, footfall, onBareLand, othersStep, type Surface } from "../audio/steps.ts";
import { groundKind, leafLitter, streamWater } from "../world/surface.ts";
import { groundSample } from "./hills.ts";
import { FLAGS } from "../net/protocol.ts";
import { type OwnFall, fallFrom, hitMark, KillerGun, ownViewNow } from "../net/deathcam.ts";
import { createRange, OWN, waterTop } from "./range.ts";
import { Hearing } from "../audio/space.ts";
import { ledgePoint } from "./viewmodelLedge.ts";
import type { Viewmodel } from "./viewmodel.ts";
import { gunHides } from "./victimTag.ts";
import { tagOver } from "./scope.ts";
import { lockPointer, MouseAsk } from "./mouseLook.ts";
import { reloadButton } from "../loadFailed.ts";
import { asksFull, fullScreenPush, fullWanted } from "./fullScreenPush.ts";
import { STANCES } from "../sim/input.ts";
import { fittedSupport, othersFits } from "./fittedSupport.ts";
import { viewLegs } from "../anim/viewLegs.ts";
import { loadPlayArmoury as loadArmoury, modelFor, reloadMove, seenAs, type Sockets, type Fit } from "./armoury.ts";
import { checkFarSunWorld } from "../render/farSun.ts";
import { checkBakedWorld, madeYard, measureBoxes, standAt } from "./playWorld.ts";
import {
  CLICK_BACK,
  CLICK_IN,
  Cover,
  eyesAmong,
  type LifeState,
  lifeStep,
  ownAlive,
  ownLife,
  othersArm,
  rangeBodies,
  sceneBodies,
  slopeUnder,
  JOINING,
  joinUntil,
  startOnline,
  type SwimPose,
} from "./onlinePlay.ts";
import { packsReady } from "../core/packs.ts";
import { loadSpan } from "../core/loadTimes.ts";
import { keepMiddle } from "./fullMap.ts";
import { PORT_KEYS, PORT_WEAPONS } from "../core/loadouts.ts";
import { fightScreen } from "./fightScreen.ts";
import { HEAD_GAP, markAt as overHead } from "./mateMarks.ts";
import { sideNote, toldOf } from "./sideNote.ts";
import { killerStatus, visorHud } from "./visorHud.ts";
import { bearingOf } from "./visorMath.ts";
import {
  aim,
  altKept,
  carriedStance,
  FlagHeld,
  Trigger,
  freshLife,
  dropPress,
  keptFromBrowser,
  wheelKept,
  TurnLog,
  heldStance,
  keyDown,
  letGo,
  RuledPitch,
  swamStance,
  tapMove,
  boundPress,
  boundRelease,
  keepNav,
  CmdHeld,
  metaRelease,
  scoreboardHeld,
  reticleKey,
  ctrlHeld,
  sightWheelMode,
  stanceKeys as stanceKeysOf,
  wheelBinds,
  wheelGesture,
  type SightPlay,
} from "./controls.ts";
import { onMac } from "./keyboardLock.ts";
import { sightWheel, stepBrightness, stepReticle, type ReticleStyle } from "./armouryReticle.ts";
import { markMaker, styleSights } from "./sightStyle.ts";
import * as SkeletonUtils from "three/addons/utils/SkeletonUtils.js";
import {
  bindHeld,
  bindIs,
  keysOf,
  lookScale,
  wheelCode,
  type Aim,
  type Settings,
  type SettingsStore,
} from "../core/settings.ts";
import { coverStrikes, depthScale, drawOver, heldScale, hfovToVfov, swimmingView } from "../render/engine.ts";
import { fetchBuiltEarly, loadBuiltTexture } from "../render/ground.ts";
import { earlyFetches } from "../core/early.ts";
import { otherShot } from "./otherShot.ts";
import { casePort, viewPort } from "./spentCase.ts";
import { actionKey, settingsMenu } from "./settingsMenu.ts";
import { gameCursor, onceCalm } from "./gameCursor.ts";
import { ARENAS, choose } from "../../../src/arenas.ts";
import { doorSearch, playSearch } from "./frontDoor.ts";
import { otherRegion } from "./regionList.ts";
import { SHADOW_ONLY } from "../render/engine.ts";
import { gunSwitch } from "./gunSwitch.ts";
import { mergeSkinnedCasters } from "../world/merge.ts";
import { GUN_IN_HAND, INDEX_ROTATION } from "./mounts.ts";
import { Captions, captionLayer } from "./captions.ts";
import { usePalette } from "./palette.ts";
import { net } from "../link/chip.ts";
import type { OnlineGame } from "./onlinePlay.ts";

// The longest the load waits, ms, for parts only other players' guns show, once it has got to drawing them.
const PARTS_WAIT = 5000;
/** How far a flat swimmer's camera sits over its drawn eyes: 18 cm over the water becomes 25. */
const SWIM_VIEW_LIFT = 0.07;

// The pack's pistol poses hold the trigger finger straight and 31° off the barrel; this lays it along the frame.
const INDEX_FIX = new THREE.Quaternion(...INDEX_ROTATION);
const playFiles = earlyFetches<ArrayBuffer>();
const fileBytes = (url: string) => () =>
  fetch(url).then(async (r) => {
    if (!r.ok) throw new Error(`${url} was refused (${r.status}): ${await r.text()}`);
    return r.arrayBuffer();
  });
const G17 = "/models/g17.glb",
  SMOKE = "/textures/smoke.webp";
const HOLES = "/textures/holes.webp",
  GROUND_FX = "/textures/groundfx.webp";

/** Starts fetching what every match reads that the door's button does not need (the rules, the pistol, the shot
 *  effects' sheets and the sounds), so play takes them in place of fetching them. */
export function fetchMatchEarly(): void {
  for (const url of [wasmUrl, G17]) playFiles.start(url, fileBytes(url));
  for (const path of [SMOKE, HOLES, GROUND_FX]) fetchBuiltEarly(path);
  fetchSoundsEarly([...PORT_WEAPONS]);
}

/** The play frame. */
export type Play = ((dt: number) => void) & {
  /** Ends what play runs on its own (the online session, the menu), for a start that fails after play began. */ stop: () => void;
  drawn?: () => { weapon: string; view: string | null; shown: boolean };
  /** Online: the loading cover is to stay up (play.ts leaves it to the frames). */ covered?: () => boolean;
  /** The view's part in the loading screen's warm-up draw: `draw` before each warm-up frame, `end` after the last. */ scopeWarm?: {
    draw(): void;
    end(): void;
  };
};

/** What play is built behind: `ready` is called once all that needs no match is built, and the match is joined when it resolves; `entered` says whether the player is in. */
interface Door {
  ready(own: Play["scopeWarm"]): Promise<void>;
  entered(): boolean;
}

export async function playMode(
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  canvas: HTMLCanvasElement,
  solids: THREE.Object3D[],
  settings: SettingsStore,
  land?: {
    ground: (x: number, z: number) => number;
    terrain: TerrainSpec;
    boxes: Box[];
    sheer: number[];
    bodyOnly: number[];
    capsules: Capsule[];
  },
  renderer?: THREE.WebGPURenderer,
  say?: (stage: string) => void,
  quit?: AbortSignal,
  door?: Door,
): Promise<Play> {
  // The door has the keys and the mouse until the match is entered.
  const addEventListener = ((type: string, heard: (e: Event) => void, how?: AddEventListenerOptions) =>
    window.addEventListener(
      type,
      (e) => {
        if (door?.entered() ?? true) heard(e);
      },
      how,
    )) as typeof window.addEventListener;
  // The player and the bodies cloned for others wear the Arberry pack's soldier, slimmed.
  const modelsFrom = performance.now();
  const [gltf, loaded, gun] = await Promise.all([
    new GLTFLoader().loadAsync("/models/arberry-slim.glb"),
    loadClips("/anim/mms.hfa"),
    playFiles.take(G17, fileBytes(G17)).then((b) => new GLTFLoader().parseAsync(b, "/models/")),
    packsReady(),
  ]);
  loadSpan("soldier models, clips and packs", modelsFrom);
  const actor = gltf.scene;
  const shoreClips = loadClips("/anim/infima-rifle-body.hfa");
  // The soldier's one mesh is weighted to 106 of its 160 bones; the others' clones keep the trimmed skin.
  trimSkins(actor);
  const clips = dropIdleBones(actor, loaded, ["ik_hand_gun"]);
  actor.traverse((o) => {
    o.castShadow = o.receiveShadow = true;
    o.frustumCulled = false;
  });
  // Other players online are clones of the body as loaded: no gun, no fitting, the clavicles at rest.
  const bare = SkeletonUtils.clone(actor);
  scene.add(actor);
  // Play draws the guns this page serves only; the rules hold more.
  const modelOf = (id: string | undefined) => modelFor(id, PLAY_DRAWN),
    seenOf = (id: string | undefined, file: string) => seenAs(id, file, PLAY_DRAWN);
  const armoury = await loadArmoury(PLAY_FILES);
  // The armoury forgets a model that failed to load: here that is a page error at start, not at the key that draws it.
  const unloaded = PLAY_FILES.filter((f) => !armoury.has(f));
  if (unloaded.length)
    throw new Error(
      `play mode: the active guns' models did not load: ${unloaded.map((f) => `/models/guns/${f}.glb`).join(", ")}`,
    );
  let adsView = 0,
    impact: import("../anim/bodyModes.ts").Impact | undefined;
  let ledge: THREE.Vector3 | null = null;
  const ledgeInView = new THREE.Vector3();
  const hand = actor.getObjectByName("hand_r"),
    triggerFinger = actor.getObjectByName("index_01_r");
  if (hand) {
    gun.scene.traverse((o) => {
      o.castShadow = true;
      o.frustumCulled = false;
    });
    gun.scene.position.fromArray(GUN_IN_HAND.position);
    gun.scene.quaternion.fromArray(GUN_IN_HAND.quaternion);
    gun.scene.scale.setScalar(GUN_IN_HAND.scale);
    hand.add(gun.scene);
  }
  // The pistol as mounted, before the armoury has shown anything in it: each other player's gun holder is a copy.
  const pistol = gun.scene.clone();
  // The slimmed soldier is for other players' eyes: the player's own view wears its arms at the full model's detail; a
  // missing file stops play at start.
  const ownArms = (await new GLTFLoader().loadAsync("/models/arberry-arms.glb")).scene;
  // One first-person view per active gun, keyed by the model others see it as; a gun with no view is a page error.
  // fpViews: every view a match can show, for the loading screen's warm-up. A loader promise per path, kept unless it fails.
  const once = <T>(kept: Map<string, Promise<T>>, path: string, load: () => Promise<T>) => {
    let p = kept.get(path);
    if (!p) {
      kept.set(path, (p = load()));
      p.catch(() => kept.delete(path));
    }
    return p;
  };
  const scenes = new Map<string, Promise<THREE.Group>>(),
    banks = new Map<string, Promise<ReadonlyMap<string, THREE.AnimationClip>>>(),
    parts = new WeaponLoader();
  const library = playLibrary({
    scene: (path) => once(scenes, path, async () => (await parts.loadAsync(path)).scene),
    clips: (path) => once(banks, path, () => loadClips(path)),
  });
  // Every part another player's gun can show, fetched beside the rest of the load and drawn in its warm-up.
  const othersParts = partKits((id, keys) => library.prepare(id, keys));
  const byId = await createActiveViews(scene, actor, ownArms);
  const fpViews: Viewmodel[] = byId.physicalViews;
  // Before the warm-up, so the shaders drawn in play are the ones it builds.
  for (const v of fpViews) {
    v.root.userData.firstPerson = true;
    drawOver(v.root);
  }
  let ownFlash: THREE.Object3D | undefined;
  const view = playView(byId);
  const fpView = view;
  mergeSkinnedCasters(actor, SHADOW_ONLY);
  // In the player's own view this body only casts the shadow; the legs-only model on its bones is what is drawn.
  const own: THREE.Mesh[] = [];
  actor.traverse((o) => {
    if ((o as THREE.Mesh).isMesh && o.layers.isEnabled(0) && !gun.scene.getObjectById(o.id)) own.push(o as THREE.Mesh);
  });
  const lower = viewLegs(actor, (await new GLTFLoader().loadAsync("/models/arberry-legs.glb")).scene);
  scene.add(lower.mesh);
  const smokeSheet = await loadBuiltTexture(SMOKE);
  const lieAlong = new THREE.Quaternion();
  const v2 = new THREE.Vector3();
  const body = new Locomotion(actor, clips);
  const ownSupport = fittedSupport(actor);
  const bodyLife: LifeState = { died: false, deadYaw: null, replayed: false };
  body.bindShore(await shoreClips);

  const world: World = {
    floor: 0,
    ground: land?.ground,
    terrain: land?.terrain,
    boxes: [...madeYard(measureBoxes(solids)), ...(land?.boxes ?? [])],
    capsules: land?.capsules ?? [],
    ladders: YARD_LADDERS,
  };
  world.sheer = land?.sheer.map((i) => i + world.boxes.length - land.boxes.length) ?? [];
  world.bodyOnly = land?.bodyOnly.map((i) => i + world.boxes.length - land.boxes.length) ?? [];
  const heardPlaces = world.ground
    ? placesOf({ ground: world.ground, boxes: world.boxes, sheer: world.sheer }, DOCK_PAD)
    : null;

  const keys = new Set<string>();
  const scripted = new Set<string>();

  // Online, presses since the last input made: a tap between two inputs (a clock move back makes none for 125 ms) still counts.
  const pressed = new Set<string>(),
    trigger = new Trigger();
  // Keys a life let go while held: their repeats do not hold them again until they are let up and pressed anew.
  const spent = new Set<string>();
  let binds = settings.value.controls.binds;
  const stanceKeys = () => stanceKeysOf(binds, settings.value.controls);
  // A stance or a latch switched from toggle to hold in play follows the key from then on: up, it is let go.
  settings.subscribe((s) => {
    binds = s.controls.binds;
    stance = heldStance(stance, keys, stanceKeys());
    for (const a of Object.keys(latched) as Latched[]) if (!s.controls[TOGGLES[a]]) latched[a] = false;
  });
  // Actions a setting can make toggles: each press flips the latch, and `isOn` reads it in place of the key.
  const TOGGLES = { sprint: "toggleSprint", walk: "toggleWalk", ads: "toggleAds" } as const;
  type Latched = keyof typeof TOGGLES;
  const latched: Record<Latched, boolean> = { sprint: false, walk: false, ads: false };
  const isOn = (a: Latched) => (settings.value.controls[TOGGLES[a]] ? latched[a] : bindHeld(keys, binds, a));
  const latch = (code: string) => {
    for (const a of Object.keys(TOGGLES) as Latched[]) {
      if (!bindIs(binds, a, code) || !settings.value.controls[TOGGLES[a]]) continue;
      latched[a] = !latched[a];
    }
  };
  // How the mouse is turning the view: from the hip, or down the sights (set each frame).
  let aimKind: Aim = "hip";
  // Whether the player's own first-person gun carries a red dot: set as it is equipped (styleSight).
  let reflex = false;
  let yaw = 0,
    pitch = THREE.MathUtils.degToRad(-7),
    stance: Stance = "stand";
  const read = (): MoveInput => ({
    forward: (bindHeld(keys, binds, "forward") ? 1 : 0) - (bindHeld(keys, binds, "back") ? 1 : 0),
    right: (bindHeld(keys, binds, "right") ? 1 : 0) - (bindHeld(keys, binds, "left") ? 1 : 0),
    yaw,
    jump: bindHeld(keys, binds, "jump"),
    mantle: bindHeld(keys, binds, "mantle"),
    sprint: isOn("sprint"),
    walk: isOn("walk"),
    stance,
    lean: 0,
  });
  // Keys that act on the player, the gun or the range do nothing until they exist (the models and the wasm load first).
  let ready = false;
  // The eye height the look limits follow: as drawn, the newest tick's.
  let wasDead = false;
  // A screen over play that keeps the mouse locked shows the game's own pointer (gameCursor.ts), so closing it needs no
  // click to take the mouse back. Made before every other mouse listener, as it must see the mouse's events first.
  const screenUp = () => menu.open;
  let linkAsks = false;
  // Heard before the game's own pointer can keep an event from the page.
  let actedAt = performance.now();
  for (const t of ["keydown", "mousedown", "mousemove", "wheel", "focus"])
    addEventListener(
      t,
      () => {
        actedAt = performance.now();
      },
      { capture: true, passive: true },
    );
  const cursor = gameCursor(canvas, () => screenUp() || linkAsks),
    linkCalm = onceCalm();
  addEventListener("mousedown", linkCalm.pressed, true);
  // The online session, once made: the menu can open while the game is still loading.
  let session: Awaited<ReturnType<typeof startOnline>> | null = null;
  // The page left for the start page, or play ended by `quit`.
  const left = new AbortController(),
    gone = AbortSignal.any(quit ? [quit, left.signal] : [left.signal]);
  // A browser that a script drives refuses the request, and the prompt would eat the script's keys.
  const fullOn = !navigator.webdriver;
  const menu = settingsMenu(settings, {
    canvas,
    onOpen: () => release(),
    fullPush: fullOn,
    // The ping as the lost-link screen knows the link: none before the first reply, nor while lost or joining again.
    status: () => {
      const s = session;
      return (
        s && {
          ping:
            s.message() !== null
              ? null
              : (net.ping ?? (s.client.clock.samples > 0 ? Math.round(s.client.clock.rtt) : null)),
          block: net.block,
        }
      );
    },
    // Every open link is closed first, so the server sees it closed and not dropped; one still opening is not waited for.
    leave: () => toDoor(),
    region: { arenas: ARENAS, at: () => net.region, me: () => net.me, move: (region) => moveTo(region) },
  });
  const moveTo = (region: string) => {
    choose(region);
    void depart(playSearch(location.search));
  };
  const depart = async (to: string) => {
    if (left.signal.aborted) return;
    left.abort();
    session?.dispose();
    const slow = setTimeout(() => menu.leaving(), 400);
    await net.leave?.();
    clearTimeout(slow);
    location.search = to;
  };
  const toDoor = (why?: "idle") => void depart(doorSearch(location.search, why));
  document.body.append(menu.el);
  // A screen, the note box or the menu up is no play: no prompt, and its keys ask nothing.
  const fullPush = fullOn
    ? fullScreenPush(document, window, canvas, {
        wanted: () => fullWanted(document, settings.value.video.fullScreen),
        inPlay: () => ready && !menu.open && !session?.covering(),
        playKey: (code) => asksFull(binds, code),
        ask: menu.pushFull,
      })
    : null;
  if (fullPush) document.body.append(fullPush.el);
  // The browser lets go of the mouse itself on Escape (or on leaving the window), often without passing the key on.
  document.addEventListener("pointerlockchange", () => {
    if (!document.pointerLockElement && !menu.open) menu.escape(false);
  });
  // Whether the body swam after the last tick its input carried: the stance latch is dropped as it starts.
  let swam = false;
  // After a focus loss, the first event back in focus says by its modifier flags which bound modifiers are still held.
  const flagHeld = new FlagHeld();
  const carryBack = (e: KeyboardEvent | MouseEvent) => {
    const { back, gone } = flagHeld.event(e, document.hasFocus() && !menu.open, binds, keys, spent);
    for (const c of back) stance = carriedStance(stance, c, stanceKeys());
    if (gone.length) stance = heldStance(stance, keys, stanceKeys());
  };
  // A bound key or mouse button pressed: the stance it asks for.
  const pressBound = (code: string) => {
    stance = boundPress(code, binds, stance, stanceKeys());
  };
  const sightPlay = (): SightPlay => ({ ready, menuOpen: menu.open, aim: aimKind, reflex });
  const setReticle = (r: Partial<ReticleStyle>) =>
    settings.update({ hud: { reticle: { ...settings.value.hud.reticle, ...r } } });
  const stepShape = (code: string) => {
    const turn = reticleKey(code, binds, sightPlay());
    if (turn) setReticle({ reticle: stepReticle(settings.value.hud.reticle.reticle, turn) });
  };
  addEventListener("keydown", (e) => {
    if (keptFromBrowser(ready, menu.open, binds, e, menu.keysHeld)) e.preventDefault();
    if (e.code === "Escape") {
      if (!e.repeat) menu.escape(true);
      return;
    }
    if (menu.open || !e.code) return;
    carryBack(e);
    if (!e.repeat) pull(e.code, e.timeStamp);
    const down = keyDown(keys, pressed, spent, e.code, e.repeat);
    if (down === "back") stance = carriedStance(stance, e.code, stanceKeys());
    if (down !== "press") return;
    latch(e.code);
    if (!e.isTrusted) scripted.add(e.code);
    pressBound(e.code);
    if (!ready) return;
    stepShape(e.code);
    pressOnce(e.code);
  });
  addEventListener("keyup", (e) => {
    keys.delete(e.code);
    scripted.delete(e.code);
    spent.delete(e.code);
    // Alt let up alone opens the menu bar in some browsers.
    if (ready && !menu.open && altKept(binds, e)) e.preventDefault();
    carryBack(e);
    stance = boundRelease(e.code, binds, stance, keys, stanceKeys(), bindIs(binds, "jump", e.code) && swam);
  });
  const cmd = new CmdHeld(onMac());
  const underCmd = (go: boolean) => {
    if (go) stance = metaRelease(binds, stance, keys, scripted, stanceKeys(), swam);
  };
  // After the two above, whichever way they returned: a key pressed with Cmd down is a tap.
  for (const t of ["keydown", "keyup"] as const) addEventListener(t, (e) => underCmd(cmd.event(e)));
  addEventListener("mousemove", carryBack);
  keepMiddle(window, () => document.pointerLockElement === canvas);
  keepNav(
    window,
    () => ready && !menu.open,
    () => binds,
  );
  // Before the key joins the held ones: the aim a press of fire is made at and what is on screen then go with it.
  const pull = (code: string, at: number) => {
    if (bindIs(binds, "fire", code))
      trigger.press(bindHeld(keys, binds, "fire"), { yaw, pitch, at, ...(online?.seen() ?? { drawn: NaN }) });
  };
  // A mouse button or wheel turn in play, as a key's press (a key's mark and red dot steps are read on keydown).
  const buttonDown = (code: string, at: number) => {
    stepShape(code);
    pull(code, at);
    keys.add(code);
    pressed.add(code);
    latch(code);
    pressBound(code);
    if (!ready) return;
    pressOnce(code);
  };
  // The keys that join again once the link is lost, and that show the connection's numbers.
  const pressOnce = (code: string) => {
    if (bindIs(binds, "rejoin", code)) online.rejoin();
    if (bindIs(binds, "numbers", code)) settings.update({ hud: { netLine: !settings.value.hud.netLine } });
  };
  const buttonUp = (code: string) => {
    keys.delete(code);
    stance = boundRelease(code, binds, stance, keys, stanceKeys(), bindIs(binds, "jump", code) && swam);
  };
  addEventListener("mousedown", (e) => {
    carryBack(e);
    const code = `Mouse${e.button}`;
    // The lost-link note brings the pointer up and names the rejoin key, which may be a mouse button; the left one clicks.
    if (linkAsks && !screenUp() && e.button !== 0) pressOnce(code);
    if (document.pointerLockElement !== canvas || cursor.on || menu.open) return;
    buttonDown(code, e.timeStamp);
  });
  // Keys and buttons held when the page loses focus never see their release: let go of them all.
  const forget = () => {
    for (const a of Object.keys(latched) as Latched[]) latched[a] = false;
  };
  const release = () => {
    letGo(keys, pressed, spent, scripted);
    trigger.clear();
    forget();
    stance = heldStance(stance, keys, stanceKeys());
  };
  const lost = () => {
    release();
    flagHeld.lost();
    cmd.lost();
  };
  addEventListener("blur", lost);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) lost();
  });
  addEventListener("mouseup", (e) => buttonUp(`Mouse${e.button}`));
  addEventListener("contextmenu", (e) => e.preventDefault());
  const route = sightWheel(),
    wheelTaps = wheelGesture();
  addEventListener(
    "wheel",
    (e) => {
      if (wheelKept(ready, menu.open, binds, e)) e.preventDefault();
      if (menu.open) return;
      // A bound turn is a tap of its bind, pressed and let go: the tap is held for the next input (holdTaps). One a swipe:
      // a sideways turn, a pinch and a swipe's tail tap nothing. A turn over an open screen's own list scrolls it, closing nothing.
      const turned = wheelCode(e.deltaY),
        step = wheelTaps(e, ctrlHeld(keys));
      const { taps, brightness } = wheelBinds(turned, binds, sightWheelMode(sightPlay()));
      if (taps && step && document.pointerLockElement === canvas && !cursor.on) {
        buttonDown(turned, e.timeStamp);
        buttonUp(turned);
      }
      // A turn tapping nothing else, aimed through a red dot, sets its brightness, up brighter.
      if (brightness) {
        const sight = route("reflex", e);
        if (sight?.action === "brightness" && sight.steps)
          setReticle({ brightness: stepBrightness(settings.value.hud.reticle.brightness, sight.steps) });
        return;
      }
    },
    { passive: false },
  );
  addEventListener("mousemove", (e) => {
    if (document.pointerLockElement !== canvas || cursor.on || menu.open) return;
    const [kx, ky] = lookScale(settings.value.controls, aimKind);
    yaw -= e.movementX * kx;
    pitch = aim(pitch, -e.movementY * ky);
  });
  if (bindHeld(keys, binds, "crouch")) stance = "crouch";

  const ruled = new RuledPitch();

  // Where the player stands until the match places them.
  const startX = 0,
    startZ = 9,
    startY = standAt(world, startX, startZ);
  let acc = 0;
  const sfx = new Sfx();
  const hearing = new Hearing(world);
  sfx.hearing = hearing;
  const captions = new Captions(),
    captionsShown = captionLayer(captions);
  sfx.heardBy = (h) => captions.add(h, performance.now());
  const switchHeard = switchWatch();
  uiSounds(document, (c) => {
    if (door?.entered() ?? true) sfx.cue(c);
  });
  for (const t of ["pointerdown", "pointerup", "keydown"]) document.addEventListener(t, () => sfx.wake(), true);
  const onlineCues = new OnlineCues();
  let screenWas = false;
  const sound = (s: Settings) => {
    sfx.hits = s.audio.hitSounds;
    sfx.hrtf = s.audio.hrtf;
  };
  const access = (s: Settings) => {
    captions.on = s.hud.captions;
    usePalette(s.hud.palette);
  };
  access(settings.value);
  settings.subscribe(access);
  sound(settings.value);
  settings.subscribe(sound);
  keepMixed(settings, document, sfx);
  const feet = new Feet();
  /** What the body stands on: the land as it is painted there, or something built. */
  // The dock's pad is land flattened under concrete: the shore's sand it would be painted as is not what is walked on.
  const landUnder = (s: { x: number; y: number; z: number }, within?: number) =>
    world.terrain && !paved(s.x, s.z) && onBareLand(s.y, world.ground?.(s.x, s.z), within)
      ? groundSample(world.terrain, s.x, s.z)
      : null;
  const underfoot = (s: { x: number; y: number; z: number }, within?: number): Surface => {
    const land = landUnder(s, within);
    return land ? groundKind(land, SEA, streamWater(world.terrain!, s.x, s.z)) : "stone";
  };
  /** Whether leaves lie over what the body stands on: they are heard over the step, and hide twigs. */
  const leafy = (s: { x: number; y: number; z: number }, within?: number): boolean => {
    const land = landUnder(s, within);
    return !!land && leafLitter(land, SEA, streamWater(world.terrain!, s.x, s.z));
  };
  const under = (s: { x: number; y: number; z: number }, within?: number) => ({
    on: underfoot(s, within),
    leaves: leafy(s, within),
  });
  let rounds = STARTING_ROUNDS;
  const rulesFrom = performance.now();
  const compiled = async () => {
    const m = await WebAssembly.compile(await playFiles.take(wasmUrl, fileBytes(wasmUrl)));
    loadSpan("rules fetch and compile", rulesFrom);
    return m;
  };
  const wasm = await compiled();
  const instance = async () => (await WebAssembly.instantiate(wasm, {})).exports as unknown as SimExports;
  // The range steps its bullets on an instance of its own.
  const rangeSim = await instance();
  checkWasm(rangeSim);
  const [holeSheet, groundFx] = await Promise.all([loadBuiltTexture(HOLES), loadBuiltTexture(GROUND_FX)]);
  const range = createRange(scene, world, sfx, rangeSim, holeSheet, smokeSheet, groundFx);
  // The red dot's mark in front of the strikes seen through it; looked up as drawn, as a fit swaps or hides its group.
  coverStrikes(() => view.root.getObjectByName("fit:reticle") as THREE.Mesh | undefined);
  const visor = visorHud();
  const fights = fightScreen(visor);
  const scores = scoreBoard(),
    summary = matchSummary(),
    summaryStep = summaryOrder();
  let summaryLast: Parameters<typeof summary.show>[0] = null;
  // What this page saw end before it loaded, if the break or its next match is still on.
  const finishedBefore = cameBackTo();
  // The match over now, for a link lost in the break.
  let ended: Finished | null = null;
  const keepEnd = finishedKeeper((f) => {
    ended = f;
    keepFinished(f);
  });
  if (finishedBefore) sawInPlay(finishedBefore.seen);
  let sideLine = sideNote(finishedBefore);
  let boardUp = false,
    summedWas = false,
    coveredWas = false;
  // Ticks stepped so far: a shot's sound is placed at its moment in the rules' run, not at the frame.
  let reloadHeard = false,
    reloadTime = 1,
    reloadEmpty = false,
    ticked = 0,
    shots = 0,
    lastYaw = yaw,
    lastPitch = pitch,
    kicks = new TurnLog();
  // The model and hold that go with the weapon in hand, on the world body and in the player's own view.
  let sockets: Sockets | null = null;
  const base = weaponById("warden");
  const fit: Fitted = { suppressor: false, dot: false };
  const rules = await instance();
  const player: PlaySim = playerSim(rules, world, 1, startX, startY, startZ, base, fit, rounds, true);
  // The rules' gait (movement::gait): the walk or jog clip and the steps players hear read the speed bots hear by.
  const gaitOf = (
    s: Pick<MoveState, "x" | "y" | "z" | "vx" | "vz" | "stance" | "grounded" | "sprinting">,
    yaw: number,
  ) => rules.hf_gait(s.x, s.y, s.z, s.vx, s.vz, STANCES.indexOf(s.stance), +s.grounded, +s.sprinting, yaw);
  const tickAsk = (live: MoveInput, takes = true): TickAsk => {
    const pulling = bindHeld(keys, binds, "fire"),
      block = online.client.own() ?? player.block();
    const { fire, press } = trigger.next(pulling, {
        takes,
        kept: pressKept(block),
        auto: autoFires(block),
        busy: gunBusy(block),
      }),
      move = { ...live, yaw: press?.yaw ?? live.yaw };
    return {
      move,
      pitch: press?.pitch ?? pitch,
      fire,
      seen: press ?? undefined,
      reload: bindHeld(keys, binds, "reload") || autoReloads(settings.value.controls.autoReload, fire, player),
      manualReload: !settings.value.controls.autoReload,
      singleFirst: settings.value.controls.fireMode === "single",
      ads: isOn("ads"),
    };
  };
  // A press's own aim is not the live one the rules' hold moves: that tick moves nothing.
  const sentPitch = (tick: number, sent: number) => {
    if (sent === pitch) ruled.sent(tick, sent);
  };
  // Sampled hidden too, for its look and stance: online() idles a hidden input (the keys were let go on hiding, `lost`).
  const sample = (takes: boolean) => {
    const taps = tapMove(keys, pressed, stanceKeys(), read, takes);
    const ask = player.input(tickAsk(taps.move ?? read(), takes));
    taps.done();
    return ask;
  };
  const downNote = document.createElement("div");
  // Clear of the middle of the window, where the pointer comes up: a stray click there presses nothing.
  const DOWN_STYLE =
    'position:fixed;left:50%;bottom:calc(50% + 28px);transform:translateX(-50%);z-index:5;box-sizing:border-box;width:max-content;max-width:min(92vw,560px);padding:20px 26px 22px;background:rgb(8 9 10/.88);border:1px solid #34363c;border-radius:3px;font:500 16px/1.5 var(--sans);color:#f7f8f8;text-align:center;white-space:pre-line;display:none';
  // A click on the words goes through to the game, which takes the mouse.
  const BACK_STYLE = `${DOWN_STYLE};pointer-events:none`;
  // In the break, along the top over the match's result, which leaves it that room.
  const DOWN_OVER_STYLE = `${DOWN_STYLE};top:8px;bottom:auto;z-index:28;padding:6px 14px;font-size:14px;line-height:1.3;max-width:96vw;align-items:center;gap:14px`;
  let noteShown: string | null = null,
    numbersAt = 0;
  // Online, until a session's first world state the loading cover stays up with what is under way written on it, and
  // the way back to the start page once it is down.
  const coverNote = document.createElement("p"),
    downText = document.createElement("div");
  /** What puts the link right, for the player to press, and the way back to the start page. */
  const linkButtons = (words: HTMLElement) => {
    const el = document.createElement("div"),
      again = document.createElement("button"),
      leave = document.createElement("button");
    const reload = reloadButton("Reload", (why) => {
      words.textContent = why;
    });
    el.className = "hf-btns";
    again.className = "hf-btn";
    // Pressed with the browser's own pointer, the press is also what takes the mouse back for play.
    again.onclick = () => {
      online?.rejoin();
      void lockPointer(canvas);
    };
    leave.className = "hf-btn quiet";
    leave.textContent = "Back to the start page";
    leave.onclick = () => toDoor();
    const other = otherRegion(ARENAS, moveTo);
    el.append(again, other.button, reload, leave);
    return {
      el,
      show: (what: "reconnect" | "reload" | null, shutOut?: string) => {
        again.textContent = shutOut ? "Try again" : "Reconnect";
        other.show(shutOut);
        again.style.display = what === "reconnect" ? "" : "none";
        reload.style.display = what === "reload" ? "" : "none";
      },
    };
  };
  coverNote.className = "hf-tip";
  coverNote.style.cssText = "white-space:pre-line;font-size:17px;color:#eef1f4";
  const coverButtons = linkButtons(coverNote),
    downButtons = linkButtons(downText);
  const cover = new Cover(document.getElementById("boot"), coverNote, coverButtons.el);
  // A link down after its world was drawn shows over the world, with the same buttons.
  downNote.append(downText, downButtons.el);
  downNote.style.cssText = DOWN_STYLE;
  document.body.append(downNote);
  let downOver = false,
    downOverWas = false;
  const mouseAsk = new MouseAsk(() => void lockPointer(canvas));
  /** Draws the note for the link as it is, none under the cover, which says it itself, and returns what it says when the link is down. */
  const downShow = (): string | null => {
    const held = document.pointerLockElement === canvas,
      open = !screenUp();
    const refused = mouseAsk.refused(
      open && online!.client.state === "playing" && !online!.covering(),
      held,
      performance.now(),
    );
    const down = online!.message(actionKey(binds, "rejoin")),
      back = !down && !held && open && (online!.joinedBack() || refused),
      came = online!.cameBack()?.how,
      now = online!.covering()
        ? null
        : (down ?? (back ? (came === "same" || came === "died" ? CLICK_BACK : CLICK_IN) : null)),
      remedy = online!.remedy();
    linkAsks = linkCalm.asks(remedy !== null);
    const covering = online!.covering(),
      shutOut = online!.shutOut();
    coverButtons.show(remedy, covering ? shutOut : undefined);
    downButtons.show(remedy, covering ? undefined : shutOut);
    if (now === noteShown && downOver === downOverWas) return down;
    noteShown = now;
    downOverWas = downOver;
    downNote.style.cssText = back ? BACK_STYLE : downOver ? DOWN_OVER_STYLE : DOWN_STYLE;
    downNote.style.display = !now ? "none" : down && downOver ? "flex" : "block";
    if (now) downText.textContent = down && downOver ? now.replace("\n", " · ") : now;
    downNote.classList.toggle("hf-slim", !!down && downOver);
    downButtons.el.style.margin = downOver ? "0" : "18px 0 0";
    downButtons.el.style.display = down && online!.failure() !== null ? "" : "none";
    return down;
  };
  void checkBakedWorld(rules.hf_world_hash() >>> 0, world.boxes.length);
  checkFarSunWorld(rules.hf_world_hash() >>> 0, world.boxes.length);
  let state = player.now,
    prev = state,
    loweredWas = 0,
    loweredNow = 0,
    adsWas = 0,
    adsNow = 0;
  let shown = player.def;
  const ownRetry = loadRetry(),
    killerRetry = loadRetry();
  // The player's own view's fall at a death.
  const fall: OwnFall = { at: null, died: false, lived: false };
  // `viewGun`, `bodyGun`: the gun the view and the own body show, the one before while a new one's parts load.
  let killerGun: KillerGun | null = null,
    killerFile = "",
    viewGun = "",
    aimShown = 0,
    killerFit = 0;
  let viewHeld = false;
  const fits = keptFits((id, keys) => library.prepare(id, keys)),
    killerHand = watchedGun(fits),
    tagHides = gunHides();
  let comingWas = "";
  // The newest ask wins: a prepare still loading for an older gun or fitting is dropped. ownAsk guards the body's gun,
  // viewAsk the player's own gun in the first-person view; the death cam's there is killerHand's, so neither cancels the other.
  let ownAsk = 0,
    viewAsk = 0;
  // A replacement view (a paired host) is only reachable once equipped: marked then, as the views are at start.
  const viewEquip = (id: string, file: string, f: Fit) => {
    view.equip(armoury, file, f, seenOf(id, file));
    viewGun = id;
    view.root.userData.firstPerson = true;
    styleSight();
  };
  // A retry (`again`) keeps its run's count and says nothing new; a failure, in the load or in putting the gun in hand, is
  // told once a run and asked again by the frame (ownRetry).
  const equip = (again = false) => {
    shown = player.def;
    if (!again) ownRetry.clear();
    sfx.prime(player.def);
    const id = player.def.id,
      model = modelOf(id),
      own = ++ownAsk,
      seen = ++viewAsk,
      keys = PORT_KEYS;
    const put = (f: Fit) => {
      if (own === ownAsk) {
        equipNow(id, model.file, f, seen === viewAsk);
        viewHeld = false;
        ownRetry.clear();
      }
    };
    // A load that never lands is a page error once its retries run out, not a silent stop on the previous gun.
    const failed = (e: unknown) => {
      const told = own === ownAsk && ownRetry.failed(performance.now());
      if (told)
        queueMicrotask(() => {
          throw told === "last"
            ? new Error(`${id} is not in hand: its parts failed to load and every retry failed`, { cause: e })
            : e;
        });
    };
    // A loaded gun goes in hand this frame; until one still loading does, another gun's view is held out of sight.
    viewHeld = [...byId].find(([, v]) => v.root === view.root)?.[0] !== id;
    const ready = fits.ready(id, keys);
    if (ready) {
      try {
        put(ready);
      } catch (e) {
        failed(e);
      }
      return Promise.resolve();
    }
    return fits
      .prepare(id, keys)
      .then(({ fit: f }) => put(f))
      .catch(failed);
  };
  const switcher = gunSwitch();
  const equipNow = (id: string, file: string, f: Fit, viewed: boolean) => {
    switcher.equip(
      () => {
        // While the killer's view runs the hands hold the killer's gun: the player's own is put back when it ends.
        if (!killerFile && viewed) {
          viewEquip(id, file, f);
        }
      },
      () => {
        ownSupport.release();
        const held = (sockets = armoury.show(gun.scene, seenOf(id, file), f));
        body.fore = held.fore;
        ownSupport.bind(held, f);
      },
    );
    styleSight();
  };
  // The saved red dot on the player's own gun in both views, after each equip and each change of it.
  const styleSight = () => {
    const own = settings.value.hud.reticle,
      size = settings.value.hud.reticleSize;
    styleSights(gun.scene, own, size);
    reflex = styleSights(view.root, own, size) && fit.dot && !killerFile;
  };
  let makeMark: ReturnType<typeof markMaker> | undefined;
  settings.subscribe((s) => {
    styleSight();
    if (menu.open) makeMark?.(s.hud);
  });
  await equip();
  camera.rotation.order = "YXZ";
  const eyes = eyesAmong(world.boxes);
  // Set by a rejoin: the new session's first drawn frame takes its aim and lie as they are, eased from nothing.
  let fresh = false;

  // What a tick stepped brings about, once per tick when first predicted (never again in a replay: a shot a correction
  // takes away was heard, and stays heard).
  // `effects` false: a tick past the frame's TICKS_KEPT, whose shots and sounds are dropped but whose state is taken.
  // `viewWet`: away at any tick since the last frame, so a dip between two frames still puts the view's gun away.
  let viewWet = false,
    ownWet = false;
  // Where a case leaves the gun: in the first-person view, and on the player's own body in the view played in.
  const seenPort = (bare = view.muzzle()) => viewPort(viewGun, view.eject?.(), bare, depthScale(camera, view.root));
  const ownPort = () => seenPort();
  const consequences = (input: MoveInput, effects = true, pressedHere = true) => {
    if (effects && player.fell > 0) sfx.thud(0, true);
    const step = feet.tick({ ...state, gait: gaitOf(state, input.yaw) }, TICK);
    if (effects && step > 0) footfall(sfx, under, state, step, feet.landed ? "land" : "step");
    // The tick the body starts to swim a toggled stance from land is dropped: the rules dive any stance asked in the water.
    const swims = !!world.terrain?.grid && treading(state.y, state.grounded, !!state.traverse);
    if (pressedHere && swims && !swam) stance = input.stance = swamStance(stance, stanceKeys());
    if (pressedHere) swam = swims;
    rounds = player.reserve;
    const v = online.view,
      eye = v ? eyes(v, yaw) : player.eye;
    for (let i = 0; i < (effects ? player.shots.length : 0); i++) {
      const d = player.shots[i];
      actor.updateMatrixWorld(true);
      const from = new THREE.Vector3(...eye),
        bare = view.muzzle();
      range.fire(
        from,
        new THREE.Vector3(...d),
        bare,
        player.def,
        OWN,
        ownPort(),
        undefined,
        undefined,
        undefined,
        new THREE.Vector3(state.vx, state.vy, state.vz),
      );
    }
    if (effects && player.shots.length) {
      sfx.shot(player.def, (ticked + player.shotAt) * TICK);
      shots++;
    }
    if (effects && player.dry) sfx.dry(player.def);
    const turned = switchHeard.turned(player);
    if (effects && turned) {
      sfx.dry(turned.def);
      captions.add(
        {
          kind: "area",
          who: "area",
          from: [0, 0, 0],
          level: 1,
          words: `${turned.def.name}: ${turned.single ? "single shot" : "full auto"}`,
        },
        performance.now(),
      );
    }
    if (player.startedReload) {
      reloadTime = player.reloading;
      reloadEmpty = player.ammo === 0;
      if (effects) sfx.reload(player.def, reloadTime, reloadEmpty, (ticked + 1) * TICK);
    }
    ownWet = swims;
    viewWet ||= swims;
    range.tick(TICK, (ticked + 1) * TICK);
  };
  // The end of a tick, after its consequences.
  const afterTick = (tick: number) => {
    // The recoil turns the view the player sends from the next tick on, as a mouse move would; nothing gives it back.
    pitch = ruled.tick(pitch, tick, player.pitch);
    const pitchWas = pitch;
    yaw -= player.turn.x;
    pitch = aim(pitch, player.turn.y);
    kicks.add(tick, -player.turn.x, pitch - pitchWas);
    // A reload the rules ended early (a death, a new gun) is silenced: its sounds were scheduled ahead.
    if (reloadCut(reloadHeard, player)) sfx.cancelReload();
    reloadHeard = player.reloading > 0;
    ticked++;
  };
  // The player is the netcode's prediction on an instance of its own.
  // Another's shots go by `seat<n>`: each name made once, and read back without cutting the string.
  const seatNames: string[] = [],
    seatName = (seat: number) => (seatNames[seat] ??= `seat${seat}`);
  const seatOf = (who: string) => {
    let n = 0;
    for (let i = 4; i < who.length; i++) n = n * 10 + who.charCodeAt(i) - 48;
    return n;
  };
  // Online, the tick whose input last changed the stance asked for: older ones are not the pressed one.
  let stanceTick = -1,
    stanceAsked = "";
  // Each other player's gun is its weapon's third-person model, unfitted, in an empty mounted as the holder is, joined (joinShown).
  // Another player's prepared fit, drawn whole on the full model (othersDrawn); loaded once a kit, the body armed again
  // (`again`) when it is ready. Every gun here carries the same parts.
  const othersFit = othersFits(
    (id, keys) => library.prepare(id, keys).then(({ fit: p }) => p),
    () => PORT_KEYS,
  );
  const otherBody = sceneBodies(
    scene,
    bare,
    clips,
    rules,
    othersArm({
      pistol,
      armoury,
      modelOf,
      seenOf,
      fitOf: (id, _fit, again) => othersFit(id, _fit, again),
      defOf: (weapon, f) => fittedDef(rules, WEAPONS[weapon] ?? player.def, f),
    }),
    (seat, eye, dir, at, weapon, _fit, view, marks, moving, barrel) => {
      const who = seatName(seat);
      const def = WEAPONS[weapon] ?? player.def,
        s = otherShot(view, !!killerFile && fpView.root.visible, marks);
      if (s.killer) {
        const bare = fpView.muzzle();
        range.fire(eye, dir, bare, def, OWN, seenPort(bare), view?.hit, s.arrive, s.marks, moving);
      } else
        range.fire(
          eye,
          dir,
          at,
          def,
          who,
          barrel && casePort(def.id, barrel),
          view?.hit,
          s.arrive,
          s.marks,
          moving,
          barrel,
        );
      // In the death cam the fatal shot is marked red, as the killer saw it; its sound is the marker's. A round with a
      // flight is marked by the range when it gets there.
      if (view?.kill && !(view.hit && view.arrive)) range.marked(true);
      // A replayed shot is heard at once from the replay's camera: its travel would land it after what the replay shows.
      sfx.shot(def, undefined, who, at.distanceTo(camera.position), [at.x, at.y, at.z], marks !== false);
    },
    world.boxes,
    (p) =>
      rules.hf_gait(
        p.pos[0],
        p.pos[1],
        p.pos[2],
        p.vel[0],
        p.vel[2],
        p.stance,
        p.flags & FLAGS.grounded ? 1 : 0,
        p.flags & FLAGS.sprinting ? 1 : 0,
        p.yaw,
      ),
    world.ground,
    (seat, at, loud, how, reach) => {
      const heard = othersStep(
        [camera.position.x, camera.position.y, camera.position.z],
        at,
        how === "step" ? loud : loud * 2,
        hearing.walled(seatName(seat)),
        reach,
      );
      if (heard) footfall(sfx, under, { x: at[0], y: at[1], z: at[2] }, loud, how, { ...heard, who: seatName(seat) });
    },
    await shoreClips,
  );
  // Other players come with the first snapshot, after the loading screen, and online the player's own arms and gun
  // only with it: a body and every gun one could hold, whole and in parts (as in a reload), and every gun as the player
  // holds it, stand in the scene for the warm-up draw, which builds their pipelines, shadows and buffers there
  // and then takes them away. Each in the shadow state play gives it (a pipeline is kept per receiveShadow).
  let ownKits: THREE.Object3D | undefined;
  if (othersParts) {
    const warm = SkeletonUtils.clone(bare);
    warm.name = "warm:others";
    warm.traverse((n) => {
      n.castShadow = n.receiveShadow = true;
    });
    const kits = await othersParts(PARTS_WAIT);
    warmGuns(armoury, warm, kits);
    if (renderer) {
      // Uploaded, not compiled: a new graph built in play has three rebuild high's reflection and light passes.
      const { _attributes: buffers } = renderer as unknown as {
          _attributes: { update(a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, type: number): void };
        },
        VERTEX = 1,
        INDEX = 2;
      makeMark = markMaker(
        (warm.getObjectByName("fit:reticle") as THREE.Mesh).clone(false),
        settings.value.hud,
        ({ geometry, material }) => {
          renderer.initTexture((material as THREE.MeshBasicMaterial).map!);
          for (const name of ["position", "uv"]) buffers.update(geometry.getAttribute(name), VERTEX);
          buffers.update(geometry.index!, INDEX);
        },
      );
    }
    ownKits = warmOwn(armoury, byId, kits, settings.value.hud, (root) => {
      drawOver(root);
    });
    drawOver(ownKits);
    warm.add(ownKits);
    await equip(true);
    scene.add(warm);
    // Every first-person view, not only the one for the gun in hand: a gun switch or a killer's gun can bring up another.
    for (const v of fpViews) v.show(true);
    lower.mesh.visible = true;
  }
  // Everything a life clears, at its end and as the next begins, online and on the range: the held keys but the moves and
  // the board (a held trigger, aim or hold-crouch key acts again only when pressed again), the toggles' latches, the
  // stance asked for and, online, a gun asked for. Placed (`facing`), the view turns level along the start's
  // heading and the sights, lean and body start from nothing. Kept: the settings, loadout, score, kill feed and view chosen.
  const freshStart = (facing: number | null) => {
    const s = { keys, pressed, spent, latched, stance, yaw, pitch };
    freshLife(
      s,
      new Set([...scripted, ...["forward", "back", "left", "right", "scoreboard"].flatMap((a) => keysOf(binds, a))]),
      facing,
    );
    // Rounds fired earlier in this picture were the last life's.
    ({ stance, yaw, pitch, shots } = { ...s, shots: 0 });
    kicks.clear();
    ruled.reset();
    trigger.clear();
    viewWet = ownWet = false;
    player.request(null);
    switchHeard.reset();
    if (facing === null) return;
    adsView = 0;
    body.restart();
    ownSupport.reset();
  };
  // The line each of the player's newest pulls left along, by tick, to bleed the body the server says it struck.
  const ownLines: ({ tick: number; eye: number[]; dir: number[] } | undefined)[] = Array(256).fill(undefined);
  // Every first-person view shown for it: three builds nothing under a hidden one, and a slot key brings another up.
  let shownWas: boolean[] | undefined,
    legsWas = false;
  const scopeWarm = {
    draw: () => {
      if (!shownWas) {
        shownWas = fpViews.map((v) => v.root.visible);
        legsWas = lower.mesh.visible;
      }
      for (const v of fpViews) v.show(true);
      lower.mesh.visible = true;
    },
    end: () => {
      ownKits = undefined;
      if (shownWas) lower.mesh.visible = legsWas;
      shownWas?.forEach((was, i) => fpViews[i].show(was));
      shownWas = undefined;
    },
  };
  await sfx.preload([...PORT_WEAPONS], (done, of) => say?.(`sounds ${done} of ${of}`));
  await door?.ready(scopeWarm);
  // A result that grew old while the player was at the door is none.
  if (door && finishedBefore && !finishedFor(location.search)) {
    sawInPlay(null);
    sideLine = sideNote(null);
  }
  actedAt = performance.now();
  const starting = joinUntil(gone, () =>
    startOnline(
      instance,
      world,
      {
        sample: (t, takes) => {
          const a = sample(takes);
          sentPitch(t, a.pitch);
          if (a.stance !== stanceAsked) {
            stanceAsked = a.stance;
            stanceTick = t;
          }
          return a;
        },
        // The Welcome's gun is shown, never asked for (nor the page's starting one).
        start: (_weapon, y) => {
          yaw = y;
          dropPress(trigger, pressed, keysOf(binds, "fire"));
          player.request(null);
        },
        // Where inputs are made, so a hidden page's next placing keeps the loadout's guns and no dead input asks for a stance.
        hurt: (event) => {
          impact = event;
        },
        hit: (e, _heard, shape) => {
          const line = ownLines[e.fired % ownLines.length];
          if (!shape || line?.tick !== e.fired) return;
          range.bleed(
            new THREE.Vector3(...hitMark(line.eye, line.dir, shape, ZONES.indexOf(e.zone))),
            new THREE.Vector3(...line.dir),
            e.damage,
          );
        },
        died: freshStart,
        moved: (facing) => {
          feet.reset();
          if (facing !== null) {
            yaw = facing;
            pitch = 0;
            ruled.reset();
            dropPress(trigger, pressed, keysOf(binds, "fire"));
          }
        },
        cut: () => {
          range.clearStreaks();
          sfx.hush();
          captions.clear();
          live.engine?.cut();
        },
        acted: () => actedAt,
        // A new session starts from its Welcome, whoever asked for it: keys held let go, the aim kept, no gun picked, no stance asked, no reload sounding from the last one.
        rejoined: () => {
          release();
          stance = "stand";
          freshStart(null);
          stanceTick = -1;
          stanceAsked = "";
          reloadHeard = false;
          fresh = true;
          sfx.cancelReload();
        },
        tick: (t, effects) => {
          player.show(t.block, t.prev);
          player.outcome(t.out, t.pushing);
          prev = player.prev;
          state = player.now;
          consequences(read(), effects, t.tick >= stanceTick);
          if (player.shots.length)
            ownLines[t.tick % ownLines.length] = { tick: t.tick, eye: [...player.eye], dir: [...player.shots[0]] };
          afterTick(t.tick);
        },
        body: otherBody,
      },
      gone,
    ),
  );
  const joined = await starting;
  // The page is on its way back to the door.
  if (!joined) return new Promise<never>(() => {});
  const online: OnlineGame = joined;
  // Online a shot's streak stops at the bodies as drawn: the client's world holds none.
  range.bodies = rangeBodies(
    (p, u, max, skip) => online.bodyCast(p, u, max, skip),
    seatOf,
    actor,
    (p, u, max) => {
      // The tick's body, moved to where the soldier is drawn.
      const { x, y, z } = actor.position;
      return rules.hf_pl_met(0, p[0] - x + state.x, p[1] - y + state.y, p[2] - z + state.z, u[0], u[1], u[2], max);
    },
  );
  session = online;
  pressed.clear();
  trigger.clear();
  ready = true;
  const tick = (real: number) => {
    cursor.sync();
    if (screenUp() !== screenWas) {
      screenWas = !screenWas;
      sfx.cue(screenWas ? "open" : "close");
    }
    const dt = real;
    acc += dt;
    underCmd(cmd.over(performance.now()));
    let input = read();
    const net = online.frame(dt);
    {
      const h = settings.value.hud;
      online.deathCam = h.deathCam;
      if (online.fight.feedLines !== h.feedLines) online.fight.feedLines = h.feedLines;
      if (!h.netLine) visor.view.net = "";
      else if (performance.now() - numbersAt > 250) {
        numbersAt = performance.now();
        visor.view.net = online.line();
      }
      const cues = onlineCues.step(online.client.state, online.fight);
      for (const c of withSting(cues, online.client.scoreboard, online.client.seat, onlineCues.sawStart))
        if (c === "win" || c === "lose") {
          if (!sfx.music.sting(c)) sfx.cue("end");
        } else sfx.cue(c);
    }
    sfx.music.want(trackOf({ link: online.client.state, over: online.fight.nextMatch !== null }));
    {
      const board = online.client.scoreboard,
        f = online.fight,
        secondsLeft = Math.ceil(board.ticksLeft / TICK_RATE);
      // A link lost in the break keeps the result as last heard, its clock running, under the message for it.
      const live = online.client.state !== "closed" && board.scores.length > 0,
        shown = live && scoreboardHeld(keys, binds);
      // In the break the summary is up unless Tab holds the board, after the player's own death screen has had its moment.
      const order = summaryStep({
          over: live && board.over,
          board: shown,
          death: f.dead && f.killer !== undefined ? f.killedAt : null,
          replayLeft: online.replayLeft(),
          breakLeft: board.over ? secondsLeft : Infinity,
          now: performance.now(),
        }),
        summed = live && order.up;
      // The summary taking the screen ends a replay still running: it does not come back after it.
      if (order.endReplay) online.endReplay();
      const lost = !shown && online.failure() !== null ? lostView(ended) : null;
      boardUp = shown || summed || !!lost;
      // The score strip is the player's own: put away in the killer's view, which is not the player's play.
      fights.strip(
        online.client.state !== "closed" && !online.killerView() ? board : null,
        online.client.seat,
        boardUp,
      );
      fights.killerCam(!!online.killerView());
      fights.update(
        f,
        yaw,
        performance.now(),
        (kill, confirm) => range.marked(kill, confirm),
        boardUp,
        f.killedAt,
        online.feedTo(),
        order.deathDone,
      );
      scores.show(
        shown
          ? {
              rows: board.rows(online.client.seat),
              over: board.over,
              secondsLeft,
              killLimit: board.killLimit,
              death: fights.deathLine(),
              killer: online.fight.killer == null ? null : online.fight.killerWho,
              down: online.fight.downs(),
            }
          : null,
        performance.now(),
        summedWas,
      );
      summedWas = summed;
      const summarised = () => summaryOf(board.rows(online.client.seat), secondsLeft, board.killLimit);
      downOver = !!lost;
      if (summed && !order.keep) summaryLast = summarised();
      if (!lost) summary.show(summed ? summaryLast : null);
      else {
        downShow();
        summary.show(lost, downNote.offsetTop + downNote.offsetHeight);
      }
      if (live)
        keepEnd(board.over, `${board.heard}`, () => ({
          where: playedAt(location.search),
          release: built(),
          next: Date.now() + secondsLeft * 1000,
          match: online!.client.matchState?.matchNumber ?? null,
          run: String(online!.client.runId),
          seen: seenInPlay(),
          summary: summarised(),
        }));
    }
    {
      acc = 0;
      if (net) {
        player.show(net.now, net.prev);
        prev = player.prev;
        state = player.now;
        acc = net.phase * TICK;
        // The gun's lowering eased between the two predicted blocks the body is drawn between.
        loweredWas = loweredOf(net.prev ?? net.now);
        loweredNow = player.lowered;
        adsWas = adsOf(net.prev ?? net.now);
        adsNow = player.ads;
        rounds = player.reserve;
        // The server's loadout: the hands follow the predicted gun's fittings.
        const life = ownLife(online.client.own());
        wasDead = !!life?.dead;

        if (life && (life.suppressor !== fit.suppressor || life.dot !== fit.dot)) {
          fit.suppressor = life.suppressor;
          fit.dot = life.dot;
          equip();
        }
        if (shown !== player.def) void equip();
        else if (ownRetry.due(performance.now())) void equip(true);
      }
      const away = online.doorLeave();
      if (away) toDoor(away);
      const down = downShow();
      const covering = online.covering();
      cover.show(covering ? (down ?? JOINING) : null, covering && online.failure() !== null);
      if (covering && !coveredWas) showFinished();
      coveredWas = covering;
    }
    fullPush?.sync();
    const a = acc / TICK;
    // Online, the body as drawn holds its course through a correction; the aim the player set is never touched.
    const drawn = net ? online!.view : null;
    const x = drawn ? drawn.pos[0] : prev.x + (state.x - prev.x) * a,
      y = bodyY(prev.y, state.y, a, drawn ? drawn.pos[1] : null),
      z = drawn ? drawn.pos[2] : prev.z + (state.z - prev.z) * a;
    // Not the held last frame of a session whose replacement could not be built.
    const first = fresh && !!net && online!.client.state === "playing";
    // The arms too: a reload, sway or aim of the lost session would ease out; the view rebuilds from the server's state.
    if (first) {
      body.restart();
      view.reset?.();
    }

    const sin = Math.sin(yaw),
      cos = Math.cos(yaw);
    const forward = -sin * state.vx - cos * state.vz,
      right = cos * state.vx - sin * state.vz;
    actor.position.set(x, y, z);
    // Online, nothing is drawn of the player until play starts.
    // The death cam shows the others from the killer's eye; the player's own body is in no snapshot, and its predicted
    // one, standing where it died, would be a wrong picture there.
    const killerView = online.killerView() ?? null;
    actor.visible = !!net && !killerView;
    // On its feet a body stays upright on a slope.
    const onLand = state.grounded && !paved(state.x, state.z) && onBareLand(state.y, world.ground?.(state.x, state.z));
    body.land = slopeUnder(world.ground, x, z, onLand, false, lieAlong);
    body.tilt.slerp(lieAlong, Math.min(1, first ? 1 : dt * 8));
    if (switcher.retry()) styleSight();
    const ownLayer = SHADOW_ONLY;
    for (const part of own) part.layers.set(ownLayer);
    gun.scene.visible = true;
    const layered = (o: THREE.Object3D) => {
      if ((o as THREE.Mesh).isMesh && o.layers.mask & (1 | (1 << SHADOW_ONLY))) o.layers.set(ownLayer);
    };
    gun.scene.traverse(layered);
    // The climb's time at the moment drawn, between the two ticks as the body's position is; at the tick it began, that tick's.
    const tr = state.traverse,
      was = prev.traverse && tr && prev.traverse.kind === tr.kind && prev.traverse.t <= tr.t ? prev.traverse.t : null;
    if (!tr) ledge = null;
    else if (was === null || tr.x !== prev.traverse?.x || tr.z !== prev.traverse?.z) {
      ledge = ledgePoint(tr, world.boxes);
    }
    const traverse = tr
      ? {
          clip: TRAVERSAL_CLIPS[tr.kind],
          palm: ledge,
          ledge: tr.y + tr.height,
          heading: Math.atan2(-tr.dx, -tr.dz),
          time: was === null ? tr.t : was + (tr.t - was) * a,
        }
      : null;
    ownSupport.restore();
    const wet = !!world.terrain?.grid && treading(state.y, state.grounded, !!state.traverse);
    const swim = wet
      ? eyeHeight(state.y, state.eye, 0, state.swimFlat, state.swimPitch) < SEA
        ? "Under"
        : "Surface"
      : undefined;
    const dead = wasDead;
    const hit = impact;
    impact = undefined;
    const swimPose: SwimPose = drawn
      ? { swimPosture: drawn.swim, swimPitch: drawn.swimPitch }
      : {
          swimPosture: prev.swimFlat + (state.swimFlat - prev.swimFlat) * a,
          swimPitch: prev.swimPitch + (state.swimPitch - prev.swimPitch) * a,
        };
    body.shoreStep(
      dt,
      !!swim || viewWet,
      !!(dead || shots || shoreAiming(player.ads) || player.reloading || state.traverse),
    );
    const reloadShown =
      player.reloading > 0 ? 1 - Math.min(reloadTime, Math.max(0, player.reloading + TICK - acc)) / reloadTime : -1;
    const life = lifeStep(bodyLife, dead, yaw, false),
      bodyYaw = life.yaw;
    if (life.revived) {
      ownSupport.reset();
      body.restart();
    }
    const movement: Parameters<typeof body.update>[1] = {
      ...swimPose,
      swim,
      dead,
      hit,
      fatal: { head: !!online?.fight.killHead },
      stance: state.stance,
      grounded: state.grounded || !!swim,
      rising: state.vy > 0,
      sprinting: state.sprinting,
      yaw: bodyYaw,
      pitch,
      ads: player.ads > 0.5,
      forward,
      right,
      gait: gaitOf(state, yaw),
      pushing: input.forward !== 0 || input.right !== 0,
      traverse,
      late: (a + (!prev.traverse === !tr ? 1 : 0)) * TICK,
    };
    body.update(dt, movement);

    // Not on the bought pistol's pack hold: turned, its trigger finger curled under the guard.
    if (!body.fullBody) triggerFinger?.quaternion.multiply(INDEX_FIX);
    actor.updateMatrixWorld(true);
    // Whatever the body is doing, the barrel points down the line the crosshair looks along; other players' bodies get the same.
    body.aimArms(gun.scene, bodyYaw, pitch);
    if (sockets) body.handTo = reloadMove(sockets, reloadShown, reloadEmpty) ? sockets.mags[0].part : null;
    body.support();
    ownSupport.apply(dt, reloadShown, reloadEmpty, body.fullBody ? 0 : body.weaponUp);
    // Last of all the body does, and before anything reads its joints.
    body.takeKick();

    // No view bob: the camera follows the eye point only.
    // The eye swings about the hips, so the sideways shift, the drop and the tilt belong to one motion. It stops short of walls.
    // Online the swim posture is the view's, eased through a correction as the tracer's is.
    // A flat swimmer's camera sits SWIM_VIEW_LIFT over the drawn eyes; its shots and head stay at the eyes.
    const eyeAt = (px: number, py: number, pz: number, h: number) => {
      const flat = drawn ? drawn.swim : prev.swimFlat + (state.swimFlat - prev.swimFlat) * a;
      const e = eyes(
        {
          pos: [px, py, pz],
          eye: h,
          swim: flat,
          swimPitch: drawn ? drawn.swimPitch : prev.swimPitch + (state.swimPitch - prev.swimPitch) * a,
        },
        yaw,
      );
      e[1] += SWIM_VIEW_LIFT * flat;
      return e;
    };
    // The rules' own aim: drawn between its last two ticks as the body is
    // (a screen faster than the ticks would see each tick as a step), then eased.
    adsView += (adsWas + (adsNow - adsWas) * Math.min(1, acc / TICK) - adsView) * (first ? 1 : Math.min(1, dt * 40));
    if (first) fresh = false;
    const [eyeX, eyeY, eyeZ] = drawn
      ? drawn.drawn(
          eyeAt(
            prev.x + (state.x - prev.x) * a,
            prev.y + (state.y - prev.y) * a,
            prev.z + (state.z - prev.z) * a,
            cameraEye(prev, state, a, adsView, drawn.ease),
          ),
        )
      : eyeAt(x, y, z, cameraEye(prev, state, a, adsView));
    // The drawn moment jumps (catch-ups, clock moves both
    // ways, block loads), and each way of spreading the turn against it replayed kicks: it is shown whole.
    const [owedYaw, owedPitch] = kicks.owed(Infinity);
    const viewYaw = yaw - owedYaw,
      viewPitch = pitch - owedPitch - ruled.owed(online.client.tick - 2 + online.client.phase);
    const fallNow = performance.now();
    fallFrom(fall, online.fight, ownAlive(online), fallNow);
    // The view lies on the body's own feet as the rules step the dead body: it falls, carries and lands with it.
    const viewNow = ownViewNow(
      fall,
      fallNow,
      !!killerView,
      { y: eyeY, pitch: viewPitch, roll: 0 },
      { x, y, z },
      (wx, wz) => waterTop(world.terrain, wx, wz),
    );
    camera.rotation.set(viewNow.pitch, viewYaw, viewNow.roll);
    camera.position.set(eyeX, viewNow.y, eyeZ);
    // In the death cam the first-person gun is the killer's, as the killer held it at the moment replayed.
    // The killer's gun starts from a fresh view: nothing of the last one's carries into it.
    const kg = killerView
      ? (killerGun ??= new KillerGun()).step(
          killerView,
          dt,
          (w, f, empty) => reloadLength(fittedDef(rangeSim, WEAPONS[w] ?? player.def, f), empty),
          rangeSim.hf_ease_aim,
        )
      : null;
    if (kg?.fresh) view.reset?.();
    // A killer with no gun in hand shows none, not the player's own.
    const killerDef = kg ? (WEAPONS[kg.weapon] ?? null) : null;
    if (killerDef) {
      const killerId = killerDef.id;
      const model = modelOf(killerId);
      const changed = killerFile !== model.file || killerFit !== kg!.fit;
      if (changed || killerRetry.due(performance.now())) {
        if (changed) killerRetry.clear();
        killerFile = model.file;
        killerFit = kg!.fit;
        const file = model.file;
        killerHand.hold(
          killerId,
          PORT_KEYS,
          (f) => {
            viewEquip(killerId, file, f);
            killerRetry.clear();
          },
          (e) => {
            if (killerRetry.failed(performance.now()))
              queueMicrotask(() => {
                throw e;
              });
          },
        );
      }
    } else if (killerGun && !kg) {
      killerGun = null;
      view.reset?.();
      if (killerFile) {
        killerFile = "";
        killerHand.drop();
        const seen = ++viewAsk,
          id = shown.id,
          { file } = modelOf(id);
        // Until the own gun's parts are here no gun is shown, not the killer's fit of it.
        viewHeld = true;
        fits.use(
          id,
          PORT_KEYS,
          (f) => {
            if (seen === viewAsk && !killerFile) {
              viewEquip(id, file, f);
              viewHeld = false;
            }
          },
          (e) => {
            ownRetry.failed(performance.now());
            queueMicrotask(() => {
              throw e;
            });
          },
        );
      }
    }
    // The killer's gun loads during the beat before the cut, so the replay's first frame has it in hand. A load that fails is told when the replay asks.
    const coming = kg ? null : online.comingGun(),
      comingDef = coming && WEAPONS[coming.weapon],
      comingNow = comingDef ? `${comingDef.id}` : "";
    if (comingNow !== comingWas) {
      comingWas = comingNow;
      if (comingDef) fits.prepare(comingDef.id, PORT_KEYS).catch(() => {});
    }
    const gunDef = killerDef ?? player.def;
    // Looking down the sights narrows the view by the gun's zoom.
    const aim = (aimShown = kg ? kg.ads : adsView);
    // Read each frame: the field of view set in play takes at once, aim narrowing it from there.
    const hipFov = hfovToVfov(settings.value.video.fov),
      fov = hipFov / (1 + (gunDef.adsZoom - 1) * aim);
    aimKind = adsView > 0.5 ? "aim" : "hip";
    if (Math.abs(camera.fov - fov) > 0.01) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }
    for (let n = shots; n > 0; n--) body.kick.shot(player.def.id, player.ads > 0.5, player.lifeShots - n + 1);
    if (killerView) {
      const k = killerView,
        [kx, ky, kz] = eyes(k, k.yaw);
      camera.rotation.set(k.pitch, k.yaw, 0);
      camera.position.set(kx, ky, kz);
    }
    // Dead in a match: no gun in the hands, no crosshair and no ammo count, only who did it and the wait.
    const down = dead || online.fight.down;
    // After the camera is placed: a mark drawn from last frame's view would trail the head it is over.
    camera.updateMatrixWorld();
    // Put away in the killer's view, whose side it is not; a change meanwhile is told once the player's own view is back.
    sideLine(toldOf(online, boardUp || !!killerView), performance.now());
    // Hidden, the view rests.
    const selected = kg ? !!killerDef && killerHand.held() : !!net && !down && !viewHeld;
    view.show(selected);
    // A swimmer's gun is put away.
    const viewSwims = kg ? !!kg.swim : !!swim;
    swimmingView.value = viewSwims ? 1 : 0;
    view.update(
      dt,
      camera,
      kg
        ? kg
        : {
            ads: adsView,
            speed: Math.hypot(state.vx, state.vz),
            grounded: state.grounded,
            lowered: loweredWas + (loweredNow - loweredWas) * Math.min(1, acc / TICK),
            reload: reloadShown,
            shots,
            empty: player.ammo === 0,
            ammo: player.ammo,
            turnX: Math.atan2(Math.sin(viewYaw - lastYaw), Math.cos(viewYaw - lastYaw)),
            turnY: viewPitch - lastPitch,
            stance: state.stance,
            climb: body.climbWeight,
            climbProgress: body.climbProgress,
            swim: swim ?? (viewWet ? "Surface" : undefined),
            sprinting: state.sprinting,
            swimVertical: swim ? state.vy : undefined,
            swimFloor: swim ? state.grounded : undefined,
            hit,
            forward,
            lateral: right,
            climbClip: traverse?.clip,
            ledge: ledge ? camera.worldToLocal(ledgeInView.copy(ledge)) : undefined,
          },
      selected && !viewSwims,
    );
    viewWet = ownWet;
    {
      const own = boardUp ? null : online.victimMark(),
        at = own && overHead(own, camera, innerWidth, innerHeight);
      const tag = at && tagOver({ x: at.x, y: at.y + HEAD_GAP }, HEAD_GAP);
      const plain = tag && view.root.visible;
      if (!plain) tagHides.reset();
      fights?.victimTag(
        plain &&
          tagHides.step(
            camera,
            view.muzzle(),
            { x: (tag.x / innerWidth) * 2 - 1, y: 1 - (tag.y / innerHeight) * 2 },
            own!.at,
            own!.top ?? [own!.at[0], own!.at[1] + own!.eye, own!.at[2]],
          )
          ? null
          : tag,
      );
    }
    drawOver(view.root);
    const shrunk = depthScale(camera, view.root);
    // Swimming, the arms are shaded where they are drawn: they stroke through the sea's surface, close to the eye.
    heldScale.value = viewSwims ? 1 : shrunk;
    const [ly, lp] = kg ? [killerView!.yaw, killerView!.pitch] : [yaw, pitch];
    range.muzzleNow(view.muzzle(), v2.set(-Math.sin(ly) * Math.cos(lp), Math.sin(lp), -Math.cos(ly) * Math.cos(lp)));
    if ((ownFlash ??= scene.getObjectByName("flash:own"))) drawOver(ownFlash);
    shots = 0;
    lastYaw = viewYaw;
    lastPitch = viewPitch;
    if (document.pointerLockElement === canvas) sfx.hold(player.def);
    const facing = camera.getWorldDirection(new THREE.Vector3());
    sfx.hear(
      [camera.position.x, camera.position.y, camera.position.z],
      [facing.x, facing.y, facing.z],
      [state.x, state.y, state.z],
    );
    sfx.ambience.update(
      [camera.position.x, camera.position.y, camera.position.z],
      !!world.terrain?.grid && camera.position.y < SEA,
      heardPlaces,
    );
    captions.hear([camera.position.x, camera.position.y, camera.position.z], [facing.x, facing.y, facing.z]);
    // The death cam replays the player's own seat as another's: never captioned.
    captions.self = seatName(online.client.seat);
    sfx.heardNow();
    captionsShown.draw(performance.now());
    // Online, nothing of a gun is shown before play: the Welcome's weapon is in hand from the first frame of play.
    const st = visor.view,
      off = !net;
    st.up = !off && !down;
    st.name = player.def.name;
    st.mag = player.mag;
    st.ammo = player.ammo;
    st.spare = rounds;
    st.reloading = player.reloading;
    st.health = player.health;
    st.armor = player.armor;
    st.carrier = player.carrier;
    st.stance = state.stance;
    st.gun = player.def.id;
    st.mode = fireModeShown(player);
    // Dead, the map turns with the death camera's heading, so it stands where that camera stands.
    st.bearing = bearingOf(facing.x, facing.z);
    st.x = down ? camera.position.x : x;
    st.z = down ? camera.position.z : z;
    st.accent = settings.value.hud.accent;
    st.hudScale = settings.value.hud.scale;
    st.mapScale = settings.value.hud.mapScale;
    st.fov = (2 * Math.atan(Math.tan((camera.fov * Math.PI) / 360) * camera.aspect) * 180) / Math.PI;
    st.whose = "";
    if (kg) {
      const kd = killerDef && fittedDef(rangeSim, killerDef, kg.fit);
      killerStatus(
        st,
        online.fight.killerName || "player",
        kg,
        kd,
        kd ? reloadLength(kd, kg.empty) : 0,
        online.killerAmmo(),
      );
    }
    visor.draw();
    range.update(dt, camera, kg ? kg.ads : down ? 1 : Math.max(adsView, 0), aimShown);
    lower.climb(dt, !!state.traverse);
    if (actor.visible && !down) lower.show(camera, hipFov);
    else lower.hide();
  };
  // The weapon in hand and the gun whose first-person view is drawn.
  const drawn = () => ({
    weapon: player.def.id,
    view: [...byId].find(([, v]) => v.root === view.root)?.[0] ?? null,
    shown: view.root.visible,
  });
  const covered = () => !!online.covering();
  const stop = () => {
    menu.el.remove();
    session?.dispose();
    lower.dispose();
  };
  return Object.assign(tick, { stop, drawn, covered, scopeWarm });
}
