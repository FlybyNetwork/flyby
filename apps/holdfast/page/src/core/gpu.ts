import type { Preset } from "./settings.ts";
import { appName, gpuPage, IOS_STEP, type Browser } from "./setup.ts";

/** What the browser's WebGPU adapter says of the card; `name` tells one card from another, for Auto's kept score. */
export interface GpuReport {
  name: string;
  vendor: string;
  architecture: string;
  fallback: boolean;
}

/** Why there is no WebGPU; `detail` is for the console and the page's small print. `device-lost`: the device went after the game started on it. */
export interface NoGpu {
  why:
    "missing" | "insecure" | "no-adapter" | "compat-only" | "adapter-threw" | "device-failed" | "device-lost" | "webgl";
  detail: string;
}

const said = (e: unknown): string => (e instanceof Error ? `${e.name}: ${e.message}` : String(e));
const cardOf = (a: GPUAdapter) => {
  const i = a.info ?? ({} as Partial<GPUAdapterInfo>),
    vendor = (i.vendor ?? "").toLowerCase(),
    architecture = (i.architecture ?? "").toLowerCase();
  return { i, vendor, architecture, name: [vendor, architecture, i.device, i.description].filter(Boolean).join(" ") };
};
const fallbackOf = (a: GPUAdapter) =>
  a.info?.isFallbackAdapter === true || (a as { isFallbackAdapter?: boolean }).isFallbackAdapter === true;
const adapterSaid = (a: GPUAdapter) =>
  `adapter ${a.info ? cardOf(a).name || "with empty info" : "without info"}${fallbackOf(a) ? " (fallback)" : ""}`;

/** How long a second ask waits: a browser just restarted can answer before its graphics process is up. */
export const RETRY_MS = 1000;
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
type Wait = (ms: number) => Promise<unknown>;

/** The card the renderer will draw on, and its adapter, which the renderer's device is made on; or why there is none. A
 *  card is asked for at high performance, again after `RETRY_MS`, then at the default power; `detail` lists each answer. */
export async function gpuReport(
  gpu: GPU | undefined = globalThis.navigator?.gpu,
  secure = globalThis.isSecureContext !== false,
  wait: Wait = sleep,
): Promise<(GpuReport & { adapter: GPUAdapter; asked?: string }) | NoGpu> {
  if (!gpu)
    return secure
      ? { why: "missing", detail: "navigator.gpu missing: this browser has no WebGPU" }
      : { why: "insecure", detail: "navigator.gpu missing: not a secure page" };
  const answers: string[] = [];
  let a: GPUAdapter | null = null,
    threw = 0;
  const asks: [string, GPURequestAdapterOptions][] = [
    ["high-performance", { powerPreference: "high-performance" }],
    [`again after ${RETRY_MS} ms`, { powerPreference: "high-performance" }],
    ["default power", {}],
  ];
  for (const [n, [ask, o]] of asks.entries()) {
    if (n === 1) await wait(RETRY_MS);
    try {
      a = await gpu.requestAdapter(o);
      if (a) break;
      answers.push(`${ask} null`);
    } catch (e) {
      threw++;
      answers.push(`${ask} threw ${said(e)}`);
    }
  }
  if (!a) {
    // Asked only to say why: the game does not run on a compatibility adapter yet, nor in software the browser did not offer.
    const probe = async (o: GPURequestAdapterOptions, what: string) => {
      const p = await gpu.requestAdapter(o).catch(() => null);
      return p ? `${what} ${adapterSaid(p)}` : `no ${what} adapter`;
    };
    const compat = await probe({ featureLevel: "compatibility" } as GPURequestAdapterOptions, "compatibility"),
      soft = await probe({ forceFallbackAdapter: true }, "fallback");
    const detail = `requestAdapter: ${answers.join(", ")}; ${compat}; ${soft}`;
    return {
      why: threw === answers.length ? "adapter-threw" : compat.startsWith("no ") ? "no-adapter" : "compat-only",
      detail,
    };
  }
  const { vendor, architecture, name } = cardOf(a);
  // Older browsers flag a software adapter on the adapter itself, newer ones on its info.
  return {
    name,
    vendor,
    architecture,
    fallback: fallbackOf(a),
    adapter: a,
    ...(answers.length ? { asked: `requestAdapter: ${answers.join(", ")}, then ${adapterSaid(a)}` } : {}),
  };
}

type Started = { device: GPUDevice; lost: () => NoGpu | null; running: () => void };

/** The renderer's device, made here and not by three, whose WebGL fallback throws away why WebGPU failed. Every feature
 *  the card offers (as three asks), or with `features` false none, and no limits above the defaults. A device that comes
 *  back already lost is refused here. `lost` names a device lost before it is read, other than by the page destroying
 *  it; any loss after `running` (the renderer started on it) is `device-lost`, as a sleep or a driver reset ends a device
 *  that worked. `featuresRefused`: requestDevice threw while asked for optional features. */
export async function startDevice(
  a: GPUAdapter,
  features = true,
  wait: Wait = sleep,
): Promise<Started | (NoGpu & { featuresRefused?: true })> {
  let device: GPUDevice;
  const listed = features ? ([...(a.features ?? [])] as GPUFeatureName[]) : [];
  const asked = features ? `${listed.length} features` : "no features";
  try {
    device = await a.requestDevice({ requiredFeatures: listed });
  } catch (e) {
    return {
      why: "device-failed",
      detail: `requestDevice with ${asked} threw ${said(e)}; ${adapterSaid(a)}`,
      ...(listed.length ? { featuresRefused: true as const } : {}),
    };
  }
  let lost: NoGpu | null = null,
    ran = false;
  void device.lost.then((l) => {
    if (ran || l.reason !== "destroyed")
      lost = {
        why: ran ? "device-lost" : "device-failed",
        detail: `device with ${asked} lost (${l.reason}) ${l.message}; ${adapterSaid(a)}`,
      };
  });
  // A browser that cannot make the device gives one already lost, which settles within the task.
  await wait(0);
  return (
    lost ?? {
      device,
      lost: () => lost,
      running: () => {
        ran = true;
      },
    }
  );
}

/** Tells of a device lost from now on, once and the moment it goes; what it returns says whether it has gone. */
export function tellLost(started: Pick<Started, "device" | "lost">, tell: (no: NoGpu) => void): () => boolean {
  let told = false;
  const gone = () => {
    const no = started.lost();
    if (no && !told) {
      told = true;
      tell(no);
    }
    return !!no;
  };
  void started.device.lost.then(gone);
  return gone;
}

/** The card and its device, or why there is none. A device refused is asked for once more on a fresh adapter (a refused
 *  ask uses the adapter up), with no optional features only if asking for them threw, as the card may refuse one it lists.
 *  `asked` and a failure's detail give every round's adapter and device answers, in order. */
export async function startGpu(
  gpu: GPU | undefined = globalThis.navigator?.gpu,
  secure = globalThis.isSecureContext !== false,
  wait: Wait = sleep,
): Promise<
  | { card: GpuReport; started: Started; asked: string | null; /** Started with no optional features. */ bare: boolean }
  | NoGpu
> {
  const answers: string[] = [];
  let refused: NoGpu["why"] | null = null,
    features = true;
  for (let round = 0; round < 2; round++) {
    const card = await gpuReport(gpu, secure, wait);
    if ("why" in card) return refused ? { why: refused, detail: [...answers, card.detail].join("; then ") } : card;
    if (card.asked) answers.push(card.asked);
    const started = await startDevice(card.adapter, features, wait);
    if (!("why" in started)) return { card, started, asked: answers.join("; then ") || null, bare: !features };
    answers.push(started.detail);
    refused = started.why;
    features = !started.featuresRefused;
  }
  return { why: refused!, detail: answers.join("; then ") };
}

/** three swaps in WebGL, and drops the error, when its WebGPU start throws: the game is never drawn on a path no check measures. */
export const fellToWebGL = (isWebGPU: boolean, card: GpuReport): NoGpu | null =>
  isWebGPU
    ? null
    : {
        why: "webgl",
        detail: `renderer fell back to WebGL; adapter ${card.name || "with empty info"}${card.fallback ? " (fallback)" : ""}`,
      };

/** The console's line for a start with no WebGPU. */
export const noGpuLine = (n: NoGpu): string => `failed to start: no WebGPU (${n.why}: ${n.detail})`;

/** A player's frame budget: 60 a second. */
export const BUDGET_MS = 1000 / 60;

/** High's frame over medium's: 9.8 against 6.3 ms at 1280x720 on an Apple M-series card, timed as the check times (one
 *  machine; at 1440p it read 12.1 against 12.3). */
export const HIGH_COST = 1.6;
/** Until the pick is timed on more machines it leans low: low from 80% of the budget at medium (play's own work is not in
 *  the check), high only where high would take under 70% of it; a tie goes to the lower tier. */
export const LOW_FROM_MS = BUDGET_MS * 0.8;
export const HIGH_UNDER_MS = (BUDGET_MS * 0.7) / HIGH_COST;

/** Auto's tier from the check's frame at medium; ultra is never picked; a software renderer is low. */
export function benchTier(g: GpuReport, mediumMs: number): Exclude<Preset, "custom"> {
  if (g.fallback) return "low";
  return mediumMs >= LOW_FROM_MS ? "low" : mediumMs < HIGH_UNDER_MS ? "high" : "medium";
}

/** Waits for the next animation frame: true once it came, false when the page is hidden, which draws none, or `limit` ms passed. */
export function nextFrame(limit?: number): Promise<boolean> {
  return new Promise((done) => {
    const end = (came: boolean) => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", look);
      done(came);
    };
    const look = () => {
      if (document.hidden) end(false);
    };
    const frame = requestAnimationFrame(() => end(true)),
      timer = limit === undefined ? undefined : setTimeout(() => end(false), limit);
    document.addEventListener("visibilitychange", look);
    look();
  });
}

/** Waits until the page is in view. */
export function pageShown(): Promise<void> {
  return new Promise((done) => {
    const look = () => {
      if (document.hidden) return;
      document.removeEventListener("visibilitychange", look);
      done();
    };
    document.addEventListener("visibilitychange", look);
    look();
  });
}

/** One frame of the check: `next` waits for an animation frame, at most the ms given, and says whether it came, as three draws the scene once a frame and only the
 *  passes after it on a second draw in the same one; `draw` gives its draw calls; `settle` waits for the card. */
interface CheckFrame {
  next: (limit: number) => Promise<boolean>;
  draw: () => number;
  settle: () => Promise<unknown>;
  hidden: () => boolean;
}

/** The median time of a frame until the card is done with it, over `ms`, and the fewest draws of a timed frame. The first
 *  `skip` frames build shaders; a frame that ends with the page hidden is not counted, and
 *  one that does not come within `ms` on a page in view counts as `ms`. Null: the page was hidden as a frame was waited for. */
export async function timeFrames(
  f: CheckFrame,
  ms = 2000,
  skip = 10,
  clock = () => performance.now(),
): Promise<{ ms: number | null; leastDraws: number }> {
  const times: number[] = [],
    end = clock() + ms;
  let leastDraws = Infinity;
  for (let i = 0; i < 600 && (clock() < end || times.length < 5); i++) {
    if (!(await f.next(ms))) {
      if (f.hidden()) return { ms: null, leastDraws: 0 };
      times.push(ms);
      continue;
    }
    const t = clock(),
      draws = f.draw();
    await f.settle();
    if (i < skip || f.hidden()) continue;
    times.push(clock() - t);
    leastDraws = Math.min(leastDraws, draws);
  }
  times.sort((a, b) => a - b);
  return { ms: times[times.length >> 1] ?? null, leastDraws: Number.isFinite(leastDraws) ? leastDraws : 0 };
}

/** The two lines shown in place of the game for each way the browser gives no WebGPU, in the player's browser's words, or
 *  in no browser's where it cannot be told. */
export function noWebGpuWords(why: NoGpu["why"], b: Browser): { title: string; step: string } {
  const app = appName(b),
    App = b.name ?? "Your browser",
    page = gpuPage(b);
  const see = page ? ` Open ${page} to see why.` : "";
  // Safari and iOS have no acceleration switch and no driver of the player's to update: the system is what updates.
  const system =
    b.os === "ios"
      ? IOS_STEP
      : b.name === "Safari"
        ? "Update macOS to get the newest Safari, or play in Chrome."
        : null;
  switch (why) {
    case "missing":
      return {
        title: "This browser cannot run Holdfast.",
        step:
          (b.os === "ios"
            ? IOS_STEP
            : b.name === "Firefox"
              ? "Update Firefox (Help, About Firefox) and restart it. On Linux, play in Chrome."
              : b.name === "Safari"
                ? "Holdfast needs Safari 26 or newer: update macOS, or play in Chrome."
                : b.chromium
                  ? `Update ${app} (Help, About) and restart it.`
                  : "Play in an up-to-date Chrome or Edge.") +
          (b.os === "linux" && b.name !== "Firefox"
            ? " If that does not help, play on Windows or macOS: few graphics cards work on Linux yet."
            : ""),
      };
    case "insecure":
      return {
        title: "This page was not opened securely, so the browser will not let the game draw.",
        step: "Open the game from its https address.",
      };
    case "no-adapter":
      return {
        title: `${App} is not letting the game use your graphics card.`,
        step:
          system ?? `${see.trim()} Turn on hardware acceleration, update your graphics driver, restart ${app}.`.trim(),
      };
    case "compat-only":
      return {
        title: "Your graphics card is missing something Holdfast needs.",
        step: "Update your graphics driver, then reload: a newer one may add it.",
      };
    case "adapter-threw":
      return {
        title: "The browser failed while looking for your graphics card.",
        step: "Restart the browser. If it happens again, update your graphics driver.",
      };
    case "device-failed":
      return {
        title: "Your graphics card was found, but it would not start.",
        step: system ?? `Update your graphics driver and restart ${app}.${page ? ` ${page} shows what is wrong.` : ""}`,
      };
    case "webgl":
      return {
        title: "Your graphics card was found, but the browser would not draw the game on it.",
        step: system ?? `Update your graphics driver and restart ${app}.${page ? ` ${page} shows what is wrong.` : ""}`,
      };
    case "device-lost":
      return {
        title: "Your graphics card stopped responding.",
        step: `Reload to start it again. If it keeps happening, restart ${app}.`,
      };
  }
}

/** The page for `no`: what happened, what to do, and in small print the reason itself, so a screenshot of it tells us why. */
export const noGpuScreen = (no: NoGpu, b: Browser): { title: string; step: string; code: string } => ({
  ...noWebGpuWords(no.why, b),
  code: `Details: ${no.why}: ${no.detail}`,
});
