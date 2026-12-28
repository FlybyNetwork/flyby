import { createHills, createTown, groundLow } from "./play/hills.ts";
import { createScatter, placeScatter, scatterCapsules, treeSheer } from "./play/scatter.ts";
import type { Box } from "./sim/types.ts";
import { YARD_LADDERS } from "./sim/world.ts";
import { TEST_HILLS, terrainHeight, type TerrainSpec } from "./sim/terrain.ts";
import { DOCK_LEVEL } from "./sim/island.ts";
import { loadIsland } from "./world/land.ts";
import * as THREE from "three/webgpu";
import { autoDue, loadedFrom, visitTier, type SettingsStore } from "./core/settings.ts";
import { lockPointer } from "./play/mouseLook.ts";
import { CASCADE_ONLY, Engine, followWaterline } from "./render/engine.ts";
import { frameClock } from "./render/noise.ts";
import { loadGroundTextures } from "./render/ground.ts";
import { bakeSurface, type BakedSurface } from "./render/bake.ts";
import { buildPipelines } from "./render/asyncPipelines.ts";
import { SURFACES, type SurfaceName } from "./render/surfaces.ts";
import { surfaceMaterial } from "./render/materials.ts";
import { boxGeo } from "./world/geo.ts";
import { castStatic, mergeStatic } from "./world/merge.ts";
import { areaOver, hiddenFrom, skipInside, viewStretch } from "./world/unseen.ts";
import { lobbySearch, type Door } from "./play/frontDoor.ts";
import { fetchMatchEarly, playMode, type Play } from "./play/playMode.ts";
import { cameBackTo, showFinished } from "./play/finishedMatch.ts";
import { loadingTips, TIP_MS, tipAt } from "./play/loadingTips.ts";
import { bakeIn, saltSets } from "./render/saltline/bake.ts";
import { createYards } from "./play/dockYard.ts";
import { TOWER, codeYardBoxes, dockBodyOnly, dockBoxes } from "./sim/dock.ts";
import { updatedSinceLoad } from "./errors.ts";
import { guarded, reloadButton, sayReload, showLoadFailed, showStopped } from "./loadFailed.ts";
import { onPackBytes, onPackSpans, packsReady, servePacks, unpackIn } from "./core/packs.ts";
import { dropHung, fetchAgain, onArrival } from "./core/download.ts";
import { live } from "./core/live.ts";
import slimPin from "virtual:packs";
import {
  groupFetched,
  loadHidden,
  loadOpen,
  loadPhase,
  loadReport,
  loadSpan,
  loadVisibility,
  type LoadEnd,
  type LoadReport,
} from "./core/loadTimes.ts";
import { EXPECT, LoadProgress, partsText, progressBar } from "./core/loadProgress.ts";
import {
  benchTier,
  fellToWebGL,
  nextFrame,
  noGpuLine,
  noGpuScreen,
  pageShown,
  startGpu,
  tellLost,
  timeFrames,
  type NoGpu,
} from "./core/gpu.ts";
import { browserHere, dismissSetup, noteSetup, setupDue, setupKey, setupWarnings } from "./core/setup.ts";

// The browser keeps the tab's visibility from the page's start (Chrome); elsewhere it is heard from boot on.
const VISIBILITY_KEPT =
  typeof PerformanceObserver !== "undefined" && PerformanceObserver.supportedEntryTypes.includes("visibility-state");

/** Gone once the load has failed or the graphics card is lost: play joins no online session after it, and leaves one it had. */
const quit = new AbortController();
/** How long the graphics check times frames for, how many it hands the card at a time and how many of these go unread. A card
 *  given one frame at a time runs at a low clock and reads two or three times slower than it plays. */
const CHECK_MS = 800,
  CHECK_BURST = 4,
  CHECK_SKIP = 2;
/** Ends play behind a message that covers the page: no soldier stays in a match unseen, and the mouse is given back. */
let leavePlay = () => quit.abort();
async function boot(door: Door | null, store: Promise<SettingsStore>): Promise<void> {
  // A load in a hidden tab runs slow (no frames, late timers): its report says for how long.
  if (!VISIBILITY_KEPT) {
    if (document.hidden) loadHidden(true, 0);
    addEventListener("visibilitychange", () => loadHidden(document.hidden));
  }
  const net = globalThis.fetch.bind(globalThis);
  servePacks(slimPin, dropHung(net), fetchAgain(net));
  onPackSpans(loadSpan);
  unpackIn(() => new Worker(new URL("./core/packWorker.ts", import.meta.url), { type: "module" }));
  // The front door is drawn already by main.ts: play loads behind it at the play page's address, and its button goes in
  // once play is ready.
  if (door) history.replaceState(history.state, "", lobbySearch(location.search));
  if (!/[?&]online=/.test(location.search))
    history.replaceState(null, "", `${location.pathname}${location.search}&online=flyby`);
  const one = new URLSearchParams(location.search);
  // The packs unpack beside the start of the graphics and the world setup, and what the match reads besides follows on the
  // same line. A failure is reported where play asks for them.
  if (navigator.gpu) void packsReady().then(fetchMatchEarly, () => {});
  // Timed from the page's start: its own files, the code and the graphics card's first answer.
  loadPhase("page", 0);
  let waiting = false;
  const yard = bakeIn(
    () => new Worker(new URL("./render/saltline/bakeWorker.ts", import.meta.url), { type: "module" }),
    (line) => console.warn(line),
  );
  // No WebGPU: the page says what to do, in place of the door too, and no WebGL picture is drawn that no check has measured.
  const gpuStart = await startGpu();
  if ("why" in gpuStart) return noWebGPU(door, gpuStart);
  const { card: gpu, started } = gpuStart;
  const bakeFrom = performance.now();
  yard?.go();
  void yard?.sets.then(() => loadSpan("yard bake", bakeFrom));
  // The game runs; what is wrong with the setup is said once a setup, at the door, and kept for the Graphics tab.
  const browser = browserHere(),
    setup = setupWarnings(browser, gpu),
    setupAt = setupKey(browser, gpu, setup);
  noteSetup(setup);
  if (door && setupDue(setup, setupAt)) door.warn(setup, () => dismissSetup(setupAt));
  const canvas = document.getElementById("view") as HTMLCanvasElement;
  const settings = await store;
  // Auto: a card not yet scored is drawn at medium behind the loading screen and scored before play; not where ?preset=
  // sets what is drawn. Numbered, so that a card scored by an older check is scored again.
  const card = `2 ${gpu.name}`;
  const auto = autoDue(settings.value.video, card) && !one.has("preset");
  let score = auto && !gpu.fallback;
  if (score) settings.showTier("medium", true);
  visitTier(settings, location.search);
  let loadedWith = loadedFrom(settings.value);
  // What is being got ready, on the loading screen; the wait lets the screen show it before the work blocks.
  const bootEl = document.getElementById("boot");
  // Play's loading screen: the stage, the bar with its share and time left, and under them a tip, turned while it loads.
  const stageEl = document.createElement("span"),
    tipEl = document.createElement("p");
  const tips = loadingTips(settings.value.controls),
    tipFrom = performance.now(),
    tipStart = Math.floor(Date.now() / 1000);
  const turnTip = () => {
    tipEl.textContent = tipAt(tips, tipStart, performance.now() - tipFrom);
  };
  stageEl.className = "hf-stage";
  tipEl.className = "hf-tip";
  turnTip();
  const tipTimer = setInterval(turnTip, TIP_MS / 6);
  const phases = score ? EXPECT : EXPECT.filter((p) => p.name !== "graphics check"),
    gate = phases.findIndex((p) => p.name === "soldier and guns");
  // The packs' size until their index gives it.
  const packBytes = Object.keys(slimPin).length ? 40e6 : 0;
  // At the door the bar runs to play being ready to go in, the packs with it; once in, the rest has a bar of its own.
  let progress = door
    ? new LoadProgress([...phases.slice(0, gate), { name: "ready", ms: 0 }], "ready", packBytes)
    : new LoadProgress(phases, "soldier and guns", packBytes);
  let packs = { got: 0, total: 0, firstAt: NaN };
  onPackBytes((got, total, firstAt) => {
    packs = { got, total, firstAt };
    progress.bytes(got, total, firstAt, performance.now());
  });
  onArrival(() => progress.news(performance.now()));
  const bar = (loadBar = door
    ? progressBar(progress, undefined, () =>
        partsText(
          groupFetched(performance.getEntriesByType("resource") as PerformanceResourceTiming[], location.origin),
          packs,
        ),
      )
    : progressBar(progress));
  if (door) door.hold(bar.el);
  else bootEl?.replaceChildren(stageEl, bar.el, tipEl);
  if (!door) showFinished(cameBackTo());
  // A counted stage (sounds 3 of 293) is one phase.
  let stageWas = "";
  const say = (stage: string) => {
    stageEl.textContent = stage ? `Loading: ${stage}` : "";
    const count = /(\d+) of (\d+)$/.exec(stage),
      kind = stage.replace(/\s*\d+ of \d+$/, "");
    progress.phase(kind, performance.now(), count ? Number(count[1]) / Number(count[2]) : 0);
    if (kind !== stageWas && stage) {
      stageWas = kind;
      loadPhase(kind);
    }
  };
  const shown = (stage: string) => {
    say(stage);
    // The line has to be drawn before the stage blocks the page, and a timer alone does not wait for a frame.
    return nextFrame(100).then(() => new Promise<void>((done) => setTimeout(done, 0)));
  };
  await shown("graphics");
  const engine = await Engine.create(canvas, settings, started.device);
  // A device that fails to start comes back lost, not refused, and the engine's start is the wait for that. Read first,
  // as a lost device can also leave three on WebGL, and the loss is then the reason.
  const lost = started.lost();
  if (lost) return noWebGPU(door, lost);
  const webgl = fellToWebGL(engine.isWebGPU, gpu);
  if (webgl) {
    started.device.destroy();
    return noWebGPU(door, webgl);
  }
  started.running();
  // Saved only once the device has held: a lost one is a failed start, not a card to remember.
  if (auto && gpu.fallback) settings.autoPicked("low", card);
  const { scene, camera, renderer } = engine;
  let play: Play | null = null;
  leavePlay = () => {
    renderer.setAnimationLoop(null);
    quit.abort();
    play?.stop();
    document.exitPointerLock?.();
  };
  // Said the moment it goes, at the door, while loading or in play.
  let left = false;
  const gone = tellLost(started, (no) => {
    if (left) return;
    noWebGPU(door, no);
    leavePlay();
  });
  // A page left by a refresh can keep its textures on the card while the next page loads its own: two copies of the
  // city fill a 12 GB card, and that whole visit runs about five times slower. Hand the memory back as the page goes.
  addEventListener("pagehide", () => {
    left = true;
    (renderer.backend as unknown as { device?: GPUDevice }).device?.destroy();
  });
  // A page kept for back and forward comes back with nothing on the card: load it again.
  addEventListener("pageshow", (e) => {
    if (e.persisted) location.reload();
  });

  await shown("surfaces");
  const t0 = performance.now();
  const baked = {} as Record<SurfaceName, BakedSurface>;
  // Their pipelines build in the graphics process while the land below is made here; only the materials wait for them.
  const baking = Promise.all(
    (Object.keys(SURFACES) as SurfaceName[]).map(async (name) => {
      baked[name] = await bakeSurface(renderer, SURFACES[name], settings.value.video.textureSize);
    }),
  ).then(() =>
    console.info(
      `[holdfast] baked ${Object.keys(baked).length} surfaces in ${(performance.now() - t0).toFixed(0)} ms, webgpu=${engine.isWebGPU}`,
    ),
  );
  // A failed bake is reported where it is waited for.
  baking.catch(() => {});

  // East of the yard: hills with a stream, and the town on its far bank.
  const land: TerrainSpec = { ...TEST_HILLS, grid: await loadIsland() };
  const ground = (x: number, z: number) => terrainHeight(land, x, z),
    townBoxes: Box[] = [];
  const scatterPlan = placeScatter(land);
  await shown("land");
  createHills(scene, land, await loadGroundTextures(), scatterPlan);
  const scatter = await createScatter(scene, townBoxes, land, scatterPlan, settings.value.video.preset),
    sheer = treeSheer(townBoxes, 0);
  await baking;

  const solids: THREE.Object3D[] = [];
  const add = (w: number, h: number, d: number, x: number, y: number, z: number, m: THREE.Material) => {
    const mesh = new THREE.Mesh(boxGeo(w, h, d), m);
    mesh.position.set(x, y + h / 2, z);
    mesh.castShadow = mesh.receiveShadow = true;
    scene.add(mesh);
    solids.push(mesh);
    return mesh;
  };
  const M = {
    sand: surfaceMaterial(baked.sand),
    asphalt: Object.assign(surfaceMaterial(baked.asphalt), { name: "asphalt" }),
    concrete: surfaceMaterial(baked.concrete, { grime: 0.6 }),
    white: surfaceMaterial(baked.plaster, { tint: 0xe8e2d2, grime: 0.8 }),
    terracotta: surfaceMaterial(baked.plaster, { tint: 0xb5603e, grime: 0.8 }),
    mustard: surfaceMaterial(baked.plaster, { tint: 0xc9962f, grime: 0.8 }),
    brick: surfaceMaterial(baked.brick, { grime: 0.5 }),
    teal: surfaceMaterial(baked.paintedMetal, { tint: 0x3f7f7a }),
    rust: surfaceMaterial(baked.paintedMetal, { tint: 0xa33b2a }),
    wood: surfaceMaterial(baked.wood),
  };
  // The yard's ground and the shooting lane out past the 200 m plate: solid for bullets, drawn by the hills' open ground.
  add(80, 1, 80, 0, -1, 0, M.sand).visible = false;
  add(14, 1, 165, 0, -1, -122.5, M.sand).visible = false;
  add(6, 0.04, 80, 0, 0, 0, M.asphalt);
  add(10, 6, 8, -10, 0, -6, M.white);
  add(8, 4, 8, -9, 0, 6, M.terracotta);
  add(9, 7, 10, 11, 0, -8, M.mustard);
  add(0.4, 2.4, 12, 6.2, 0, 6, M.brick);
  add(6, 0.25, 6, 10, 0, 7, M.concrete);
  add(2.4, 2.6, 6, 10, 0.25, 7, M.teal);
  add(2.4, 2.6, 6, 3.6, 0, -16, M.rust);
  add(1, 1, 1, -3.4, 0, 2, M.wood);
  add(1, 1, 1, -3.3, 1, 2.1, M.wood);
  add(1.2, 1.2, 1.2, -4.6, 0, 2.3, M.wood);
  add(3, 1.1, 0.5, 0.5, 0, 12, M.concrete);
  // The yard's ladders are drawn only: they stay out of `solids`.
  const rungs: THREE.Mesh[] = [];
  for (const l of YARD_LADDERS) {
    const part = (w: number, h: number, y: number, side: number) => {
      const mesh = new THREE.Mesh(
        boxGeo(Math.abs(l.nz) * w + Math.abs(l.nx) * 0.05, h, Math.abs(l.nx) * w + Math.abs(l.nz) * 0.05),
        M.rust,
      );
      mesh.position.set(l.x + l.nx * 0.05 + l.nz * side, y, l.z + l.nz * 0.05 - l.nx * side);
      mesh.castShadow = mesh.receiveShadow = true;
      scene.add(mesh);
      rungs.push(mesh);
    };
    for (const side of [-l.width / 2, l.width / 2]) part(0.05, l.y1 - l.y0 + 0.9, (l.y0 + l.y1 + 0.9) / 2, side);
    for (let y = l.y0 + 0.3; y < l.y1; y += 0.3) part(l.width, 0.04, y, 0);
  }
  mergeStatic(scene, [...solids, ...rungs]);

  await shown("town");
  // Every piece stands on the town's shelf (the first pad), so the walls' grime rises from its height.
  const shelf = land.pads![0],
    townFloor = ground(shelf.x, shelf.z);
  let stepFrom = performance.now();
  const step = (name: string) => {
    loadSpan(`town ${name}`, stepFrom);
    stepFrom = performance.now();
  };
  await createTown(scene, townBoxes, ground, undefined, (name, colour) => {
    const tint = colour.clone();
    if (name.startsWith("plaster"))
      return surfaceMaterial(baked.plaster, { tint, grime: 0.7, ground: townFloor, world: true });
    if (name === "stone") return surfaceMaterial(baked.concrete, { grime: 0.5, ground: townFloor, world: true });
    if (name === "roof") return surfaceMaterial(baked.plaster, { tint, world: true });
    if (name === "wood" || name === "shutter") return surfaceMaterial(baked.wood, { tint, world: true });
    return null;
  });
  step("houses");
  const sheets = await yard?.sets;
  step("yard bake wait");
  createYards(scene, ground, engine.sun, sheets ? saltSets(sheets, settings.value.video.anisotropy) : null, step);
  castStatic(scene, engine.sun);
  step("shadow casters");
  // Two heights of eye over the dock: up to over the tower's roof, the highest its stairs reach, and up to a jump over the
  // quay, which the ground hides more from. Higher (the crane, a camera pulled up), the eye is out and everything is drawn.
  const dock = dockBoxes(),
    high = areaOver(dock, DOCK_LEVEL + TOWER.roof + 2),
    low = areaOver(dock, DOCK_LEVEL + 4);
  const dockBody = dockBodyOnly().map((i) => townBoxes.length + i);
  townBoxes.push(...dock);
  // The code yard's solids stand whether or not its textures baked: the rules' world has them too.
  const codeYard = codeYardBoxes(ground),
    codeBody = codeYard.bodyOnly.map((i) => townBoxes.length + i);
  townBoxes.push(...codeYard.boxes);
  // Before play adds the players: only what never moves may be left out by where it stands.
  // 2.2 covers a 21:9 screen at the default field of view (2.15); 16:9 is 1.83.
  const WIDEST_VIEW = 2.2,
    OUTSIDE = new THREE.Vector3(0, Infinity, 0);
  const under = groundLow(land),
    fromHigh = hiddenFrom([...scene.children], under, high, engine.sun, WIDEST_VIEW),
    fromLow = hiddenFrom([...scene.children], under, low, engine.sun, WIDEST_VIEW).filter((m) => !fromHigh.includes(m));
  const skipHigh = skipInside(high, fromHigh),
    skipLow = skipInside(low, fromLow);
  step("hidden sets");
  // Before every render of the scene, those inside the play step included, so all draw this frame's skip.
  // A view wider than the lists allow for could show a left-out set's shadow: it counts as outside, and all is drawn.
  let warming = false;
  scene.onBeforeRender = () => {
    const eye = !warming && viewStretch(camera) <= WIDEST_VIEW ? camera.position : OUTSIDE;
    skipHigh(eye);
    skipLow(eye);
  };
  let entered: Promise<void> | undefined;
  if (door) {
    // Ready once the packs are in: a match's button goes in, and the rest is built behind the door while the player looks at it.
    await packsReady();
    if (gone()) return;
    progress.finish();
    loadBar?.stop();
    waiting = true;
    door.ready();
    progress = new LoadProgress(phases.slice(gate), "soldier and guns", 0, performance.now());
    progress.bytes(packs.got, packs.total, packs.firstAt, performance.now());
    entered = door.entered.then(async (search) => {
      // What was built at load from a setting changed at the door, or a newer release than this page: play is loaded afresh.
      if (loadedFrom(settings.value) !== loadedWith || (await updatedSinceLoad())) {
        location.replace(search);
        return new Promise(() => {});
      }
      if (gone() || quit.signal.aborted) return;
      waiting = false;
      void import("./link/open.ts").then(({ early }) => early());
      const inBar = (loadBar = progressBar(progress));
      bootEl?.replaceChildren(stageEl, inBar.el, tipEl);
      // Shown at once, then the door taken away: no frame of the bare canvas between them.
      bootEl?.classList.remove("done");
      void bootEl?.offsetWidth;
      bootEl?.style.removeProperty("transition");
      // Fresh as of now, however long the player was at the door.
      showFinished();
      door.close();
    });
    entered.catch(() => {});
  }
  camera.rotation.order = "YXZ";
  // Everything is drawn once behind the door or the loading screen, whichever way it lies: a thing first drawn in play (on
  // turning to face it) stops the game while its shader is built.
  const warm = async (own?: Play["scopeWarm"]) => {
    // What the dock hides from where the camera stands is drawn too.
    warming = true;
    const culled: THREE.Object3D[] = [];
    scene.traverse((o) => {
      if (o.frustumCulled) {
        culled.push(o);
        o.frustumCulled = false;
      }
    });
    // Casters cut by cell join a cascade only while their shadow falls in view (world/merge.ts): all cast in the warm-up,
    // so the index they share is uploaded now.
    const cells: THREE.Object3D[] = [],
      fit = engine.sun.shadow.updateMatrices,
      cascades = Array.from({ length: engine.sun.shadow.getViewportCount() }, (_, i) => 1 << (CASCADE_ONLY + i)).reduce(
        (a, b) => a | b,
      );
    scene.traverse((o) => {
      if (o.name.endsWith(":cast")) cells.push(o);
    });
    engine.sun.shadow.updateMatrices = (light, view) => {
      fit(light, view);
      for (const o of cells) o.layers.mask |= cascades;
    };
    // Three times, browser frames apart, through the async builder: building a frame's graphs (the anti-aliasing's, the
    // copy's own) resets the copy, ambient-occlusion, reflection, bounce-light and held-gun blur passes' materials after
    // they drew, and the first frame after what is held is put away does so again. The anti-aliasing's history starts at
    // play's first frame.
    const draw = () => {
      own?.draw();
      engine.render(true);
    };
    await buildPipelines(renderer, draw);
    // A hidden tab draws no frames: the load goes on without one.
    await nextFrame();
    await buildPipelines(renderer, draw);
    draw();
    await (renderer.backend as unknown as { device?: GPUDevice }).device?.queue.onSubmittedWorkDone();
    own?.end();
    engine.cut();
    await buildPipelines(renderer, () => engine.render());
    engine.render();
    warming = false;
    engine.cut();
    for (const o of culled) o.frustumCulled = true;
    engine.sun.shadow.updateMatrices = fit;
  };
  // Scores the card and takes its tier; `score` stays on when the page was hidden before enough was timed.
  const check = async (own?: Play["scopeWarm"], others?: THREE.Object3D) => {
    const device = (renderer.backend as unknown as { device: GPUDevice }).device,
      { nodeFrame } = (renderer as unknown as { _nodes: { nodeFrame: { update(): void } } })._nodes;
    if (others) others.visible = false;
    const timed = await timeFrames(
      {
        next: nextFrame,
        draw: () => {
          let draws = Infinity;
          // three draws the scene once a node frame, and a browser frame moves that on by one.
          for (let i = 0; i < CHECK_BURST; i++) {
            if (i) nodeFrame.update();
            renderer.info.reset();
            engine.render();
            draws = Math.min(draws, renderer.info.render.drawCalls);
          }
          return draws;
        },
        settle: () => device.queue.onSubmittedWorkDone(),
        hidden: () => document.hidden,
      },
      CHECK_MS,
      CHECK_SKIP,
    );
    if (others) others.visible = true;
    // A device lost in the check draws nothing (three skips the frames), so its near-zero time is no score to keep.
    if (gone() || timed.ms === null) return;
    // A tier chosen at the door meanwhile stands.
    if (!(score &&= autoDue(settings.value.video, card))) return;
    score = false;
    const ms = timed.ms / CHECK_BURST,
      tier = benchTier(gpu, ms);
    // Another tier's passes are built now, not on the first frame of play; it is kept only once that has drawn.
    if (tier !== "medium") {
      const asLoaded = loadedFrom(settings.value) === loadedWith;
      settings.showTier(tier, true);
      // The start stands for this tier too: only a change made at the door loads play afresh.
      if (asLoaded) loadedWith = loadedFrom(settings.value);
      await warm(own);
      // One chosen while its shaders were built stands too.
      if (gone() || !autoDue(settings.value.video, card)) return;
    }
    // A start without the card's features times slower than the card: its tier is this visit's, not saved.
    if (!gpuStart.bare) settings.autoPicked(tier, card);
    console.info(
      `[holdfast] graphics check on ${gpu.name || "an unnamed card"}: ${ms.toFixed(1)} ms a frame at medium, ${timed.leastDraws} draws at least, Auto picks ${tier}`,
    );
  };
  /** All that can be got ready before the match is joined, then the wait for the player to go in. */
  const prepare = async (own?: Play["scopeWarm"]) => {
    await shown("shaders");
    await warm(own);
    // The warm-up is the device's first real work: a loss there shows here, before Auto times a dead device.
    if (gone()) return;
    const others = scene.getObjectByName("warm:others");
    if (score) {
      await shown("graphics check");
      await check(own, others);
    }
    // Opened in a tab nobody saw: scored while the player is at the door, not once they stand in the match.
    while (waiting && score && !gone() && autoDue(settings.value.video, card)) {
      await Promise.race([pageShown(), entered]);
      await check(own, others);
    }
    others?.removeFromParent();
    if (gone()) return;
    if (waiting) loadPhase("lobby");
    await entered;
  };
  await shown("soldier and guns");
  // Seen from among the containers, where play is.
  camera.position.set(588, DOCK_LEVEL + 1.6, 140);
  camera.rotation.set(0, 1, 0);
  const frames = (play = await playMode(
    scene,
    camera,
    canvas,
    solids,
    settings,
    {
      ground,
      terrain: land,
      boxes: townBoxes,
      sheer,
      bodyOnly: [...sheer, ...dockBody, ...codeBody],
      capsules: scatterCapsules(scatterPlan),
    },
    engine.renderer,
    say,
    quit.signal,
    { ready: prepare, entered: () => !waiting },
  ));
  if (gone()) return frames.stop();
  // Until the match places the player.
  camera.position.set(0, 1.7, 14);

  // A browser refuses the mouse for about a second after Escape: the next click takes it.
  canvas.addEventListener("click", () => {
    void lockPointer(canvas);
  });
  live.engine = engine;
  await shown("match");
  // Play's own first frames: what shows itself on them (the flashes' pass, the map's squares) is built here.
  await buildPipelines(renderer, () => {
    frames(0);
    engine.render();
  });
  engine.render();
  engine.cut();
  if (gone()) return;
  // Play is ready: the load ends here, not at a frame, which a hidden tab would hold back.
  const load = endLoad("played");
  // For scripts that drive a browser.
  (window as unknown as { __holdfastPlayed: unknown }).__holdfastPlayed = Object.freeze({
    load,
    boot: load?.phases.map((p) => `${p.name} ${Math.round(p.to - p.from)}`).join(", ") ?? "",
    drawn: frames.drawn,
  });
  progress.finish();
  loadBar?.stop();
  await shown("");
  if (gone()) return;
  // A tab hidden during the check ends its load unscored: the card is scored as the page is next seen, before play's first
  // frame, unless a tier was chosen meanwhile.
  while (score && autoDue(settings.value.video, card)) {
    stageEl.textContent = "Loading: graphics check";
    await pageShown();
    await check(frames.scopeWarm);
    if (gone()) return;
  }
  // Online play takes the cover away itself, once its first world state is in.
  if (!frames.covered?.()) bootEl?.classList.add("done");
  clearInterval(tipTimer);

  // `frameMs`: a whole frame, screen to screen, smoothed.
  let last = performance.now(),
    frameMs = 0;
  // A preset change rebuilds the post graph: the own view is drawn in the new one, into a target never shown, for two
  // frames, so its next showing builds nothing.
  let graphs = engine.graphs,
    rewarm = 0;
  const frame = () => {
    const now = performance.now(),
      dt = Math.min(0.05, (now - last) / 1000);
    frameMs = frameMs * 0.95 + (now - last) * 0.05;
    last = now;
    frames(dt);
    scatter(camera, dt);
    frameClock.value += dt;
    followWaterline(engine.camera, dt);
    const warm = frames.scopeWarm;
    if (warm && engine.graphs !== graphs) {
      graphs = engine.graphs;
      rewarm = 2;
    }
    if (rewarm > 0 && warm) {
      engine.renderUnseen(warm.draw, warm.end);
      rewarm--;
    }
    engine.render();
  };
  // The frame counter, a setting.
  const fps = document.createElement("div");
  fps.id = "hf-fps";
  fps.style.cssText =
    "position:fixed;left:8px;top:8px;font:400 13px/1.4 var(--mono);color:#f7f8f8;text-shadow:0 0 2px #000;pointer-events:none;z-index:20;display:none";
  document.body.append(fps);
  let told = 0;
  renderer.setAnimationLoop(
    guarded(
      () => {
        const now = performance.now();
        frame();
        const on = settings.value.video.showFps;
        if (on !== (fps.style.display === "block")) fps.style.display = on ? "block" : "none";
        if (on && now - told > 250) {
          told = now;
          fps.textContent = `${Math.round(1000 / frameMs)} fps`;
        }
      },
      (err) => {
        // Said first: leaving a broken play may fail too.
        if (!gpuTold) showStopped(err);
        leavePlay();
      },
      () => settings.value.video.frameCap,
    ),
  );
}

let loadBar: { stop(): void } | undefined;

/** Ends a load under way and reports its timings, marked with how it ended; a load already ended is left. */
function endLoad(end: LoadEnd): LoadReport | undefined {
  if (!loadOpen()) return undefined;
  loadPhase("");
  if (VISIBILITY_KEPT) loadVisibility(performance.getEntriesByType("visibility-state"));
  const load = loadReport(
    performance.getEntriesByType("resource") as PerformanceResourceTiming[],
    location.origin,
    end,
  );
  for (const line of load.lines) console.info(`[holdfast] ${line}`);
  return load;
}

/** Why the graphics are gone is on the screen: a load that then fails on it says nothing over that. */
let gpuTold = false;

function noWebGPU(door: Door | null, no: NoGpu): void {
  gpuTold = true;
  door?.close();
  const el = document.getElementById("boot");
  if (!el) return;
  el.classList.remove("done");
  const box = document.createElement("div"),
    title = document.createElement("h1"),
    step = document.createElement("p");
  box.className = "hf-nogpu";
  const screen = noGpuScreen(no, browserHere()),
    code = document.createElement("p");
  title.textContent = screen.title;
  step.textContent = screen.step;
  code.textContent = screen.code;
  code.className = "hf-nogpu-code";
  // A page not opened securely comes back the same: its words say what to open instead.
  const again =
    no.why === "insecure"
      ? null
      : reloadButton("Reload", (why) => {
          step.textContent = why;
        });
  const about = document.createElement("p"),
    link = document.createElement("a");
  link.href = "/about/";
  link.textContent = "See how it works";
  link.style.color = "#f4c95d";
  about.append(link, " meanwhile.");
  box.append(title, step, ...(again ? [again] : []), code, about);
  // Whatever keeps the game away, they see what it is.
  void import("./play/film.ts").then(({ gameFilm }) => box.append(gameFilm()), (e: unknown) => console.warn(e));
  el.replaceChildren(box);
  console.error(noGpuLine(no));
  loadBar?.stop();
  endLoad("failed");
}

/** Loads the game, behind `door` when main.ts drew one, on the page's one settings store. */
export const start = (door: Door | null, settings: Promise<SettingsStore>): void =>
  void boot(door, settings).catch((err) => {
    console.error(err);
    leavePlay();
    loadBar?.stop();
    endLoad("failed");
    if (!gpuTold) {
      showLoadFailed(door, err);
      // A release that changed the packs under an open page fails its start: say so, not the file that failed.
      void updatedSinceLoad().then((updated) => {
        if (updated) sayReload(door);
      });
    }
    // Thrown on, so a failed start (a model that did not load) is a page error, not only a console line.
    throw err;
  });
