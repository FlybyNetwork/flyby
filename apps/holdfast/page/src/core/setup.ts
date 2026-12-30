import type { GpuReport } from "./gpu.ts";
import { browserStore, keep, kept } from "./storage.ts";

/** The browser as it names itself; `name` null where it cannot be told. `chromium`: Chrome's engine, whose pages and
 *  flags (chrome://gpu) it shares. */
export interface Browser {
  name: "Chrome" | "Edge" | "Firefox" | "Safari" | null;
  chromium: boolean;
  major: number | null;
  os: "windows" | "mac" | "linux" | "chromeos" | "android" | "ios" | null;
}

interface UaData {
  brands?: { brand: string; version: string }[];
  platform?: string;
}

const OS: [RegExp, Browser["os"]][] = [
  [/windows/i, "windows"],
  [/android/i, "android"],
  [/cros|chrome ?os/i, "chromeos"],
  [/iphone|ipad|ios/i, "ios"],
  [/mac/i, "mac"],
  [/linux/i, "linux"],
];

/** From navigator.userAgentData where the browser has it (Chromium, secure pages), else the user agent string. An iPad's
 *  Safari sends the Mac user agent: a Mac with a touch screen (`touchPoints` above 1) is iOS. */
export function browserOf(ua: string, data?: UaData | null, touchPoints = 0): Browser {
  const found = OS.find(([re]) => re.test(data?.platform || ua))?.[1] ?? null;
  const os = found === "mac" && touchPoints > 1 ? "ios" : found;
  const at = (s: string | undefined) => (s && Number.isFinite(parseInt(s, 10)) ? parseInt(s, 10) : null);
  if (data?.brands?.length) {
    const of = (b: string) => data.brands!.find((x) => x.brand === b)?.version;
    const name = of("Microsoft Edge") ? "Edge" : of("Google Chrome") ? "Chrome" : null;
    return {
      name,
      chromium: !!of("Chromium"),
      major: at(of(name === "Edge" ? "Microsoft Edge" : name ? "Google Chrome" : "Chromium")),
      os,
    };
  }
  const m = (re: RegExp) => re.exec(ua)?.[1];
  if (m(/Firefox\/(\d+)/)) return { name: "Firefox", chromium: false, major: at(m(/Firefox\/(\d+)/)), os };
  if (m(/Edg\/(\d+)/)) return { name: "Edge", chromium: true, major: at(m(/Edg\/(\d+)/)), os };
  if (m(/Chrome\/(\d+)/))
    return {
      name: /OPR\/|Vivaldi|YaBrowser/.test(ua) ? null : "Chrome",
      chromium: true,
      major: at(m(/Chrome\/(\d+)/)),
      os,
    };
  if (/Safari\//.test(ua) && m(/Version\/(\d+)/))
    return { name: "Safari", chromium: false, major: at(m(/Version\/(\d+)/)), os };
  return { name: null, chromium: false, major: null, os };
}

/** This page's browser. */
export const browserHere = (nav: Navigator = navigator): Browser =>
  browserOf(nav.userAgent, (nav as { userAgentData?: UaData }).userAgentData, nav.maxTouchPoints);

/** The browser's name for the player, or a neutral one. */
export const appName = (b: Browser): string => b.name ?? "your browser";
/** The browser's own page on its graphics, where it has one. */
export const gpuPage = (b: Browser): string | null =>
  b.name === "Edge" ? "edge://gpu" : b.chromium ? "chrome://gpu" : b.name === "Firefox" ? "about:support" : null;
const flagPage = (b: Browser) => (b.name === "Edge" ? "edge://flags" : "chrome://flags");
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
/** What an iOS player does for a browser the game runs in, whatever the browser. */
export const IOS_STEP = "Update iOS (Settings, General, Software Update): Holdfast needs iOS 26 or newer.";

/** Chrome 127 gave the adapter its `info`, which names the card for Auto's kept pick and for every check here. */
// https://developer.chrome.com/blog/new-in-webgpu-127#gpuadapter_info_attribute
export const MIN_CHROME = 127;
/** Where WebGPU is on by default (gpuweb Implementation-Status): Firefox 141 on Windows, 147 on every macOS; Safari 26. */
const NEEDS = (b: Browser): number | null =>
  b.chromium ? MIN_CHROME : b.name === "Firefox" ? (b.os === "mac" ? 147 : 141) : b.name === "Safari" ? 26 : null;

/** The browsers of NEEDS, for whoever has none of them. */
export const RUNS_IN = `Holdfast draws with WebGPU. Chrome and Edge have it from version ${MIN_CHROME}, Safari from 26, and Firefox from 141 on Windows and 147 on a Mac.`;

type SetupId = "old-browser" | "software" | "power-saving" | "linux";
/** Each warning in a few words, for the Graphics tab's line. */
export const SETUP_SHORT: Record<SetupId, string> = {
  "old-browser": "Old browser",
  software: "Drawing in software",
  "power-saving": "Power-saving graphics chip",
  linux: "Linux",
};
/** A fault in the player's setup that still lets the game run. */
interface SetupWarning {
  id: SetupId;
  title: string;
  step: string;
}

// Software adapters as WebGPU implementations name them: Chrome's SwiftShader, Mesa's llvmpipe and lavapipe, Windows' WARP.
const SOFTWARE = /swiftshader|llvmpipe|lavapipe|softpipe|basic render|\bwarp\b/i;
// Intel's built-in chips as Dawn names their architecture (gen-9, gen-12lp, xe-lpg); its Arc cards are gen-12hp (A) and xe-2hpg (B).
const INTEL_BUILT_IN = /^(gen-\d+(lp)?|xe-\d?lpg?)$/;

/** What is wrong with a setup the game runs on, from the browser and the card the renderer draws on; empty when nothing. */
export function setupWarnings(b: Browser, card: GpuReport): SetupWarning[] {
  const out: SetupWarning[] = [],
    app = appName(b),
    needs = NEEDS(b);
  if (needs !== null && b.major !== null && b.major < needs) {
    // Every iOS browser is Safari's engine, which comes with iOS: its Version is the iOS version.
    const named = b.os === "ios" ? "iOS" : null;
    out.push({
      id: "old-browser",
      title: `${named ?? b.name ?? "This browser"} ${b.major} is older than Holdfast needs: ${named ?? b.name ?? "Chrome"} ${needs} or newer.`,
      step: named
        ? IOS_STEP
        : b.name === "Safari"
          ? "Update macOS to get the newest Safari, or play in Chrome."
          : `Update ${app} (Help, About) and restart it.`,
    });
  }
  if (card.fallback || SOFTWARE.test(card.name)) {
    const settings = b.name === "Edge" ? "edge://settings/system" : b.chromium ? "chrome://settings/system" : null;
    out.push({
      id: "software",
      title: `${cap(app)} is drawing the game in software, without your graphics card, so it will run slowly.`,
      step: settings
        ? `Open ${settings}, turn on "Use graphics acceleration when available" and restart ${app}. Then open ${gpuPage(b)}: WebGPU should say "Hardware accelerated". If not, update your graphics driver.`
        : b.name === "Firefox"
          ? "In Firefox settings, under Performance, turn on hardware acceleration and restart Firefox. about:support shows what it uses. If nothing changes, update your graphics driver."
          : "Turn on hardware acceleration in the browser's settings, restart it, and update your graphics driver.",
    });
  }
  // Chrome on Windows ignores the renderer's high-performance ask and draws on the chip Windows gives it.
  if (
    b.chromium &&
    b.os === "windows" &&
    card.vendor === "intel" &&
    INTEL_BUILT_IN.test(card.architecture) &&
    !card.fallback
  ) {
    out.push({
      id: "power-saving",
      title: "The game is running on Intel's built-in graphics, the power-saving chip.",
      step: `If this computer also has an NVIDIA or AMD card, give it to ${app}: Windows Settings, System, Display, Graphics, ${app}, High performance. Or turn on ${flagPage(b)}/#force-high-performance-gpu. Then restart ${app}.`,
    });
  }
  if (b.os === "linux") {
    out.push({
      id: "linux",
      title: "Few graphics cards run the game well on Linux yet.",
      step: "If the game stutters, flickers or draws wrongly, update your graphics driver, or play on Windows or macOS.",
    });
  }
  return out;
}

/** One setup: the browser, its version, the system, the card and what was found. A change to any shows the warning again. */
export const setupKey = (b: Browser, card: GpuReport, found: SetupWarning[]): string =>
  [b.name ?? "other", b.major ?? "?", b.os ?? "?", card.name || "?", ...found.map((w) => w.id)].join("|");

const SEEN = "holdfast.setupSeen";
/** Whether the warning for this setup is still to be shown: it has some, and they were not dismissed on this setup. */
export const setupDue = (found: SetupWarning[], key: string, store = browserStore()): boolean =>
  found.length > 0 && kept(SEEN, store) !== key;
/** The player dismissed this setup's warning. */
export const dismissSetup = (key: string, store = browserStore()): boolean => keep(SEEN, key, store);

let found: SetupWarning[] | null = null;
const heard = new Set<() => void>();
/** What the start check found on this page, for the settings menu's Graphics tab; null before the check. */
export const setupFound = (): SetupWarning[] | null => found;
export const noteSetup = (w: SetupWarning[] | null): void => {
  found = w;
  for (const f of heard) f();
};
/** `f` runs each time the check's finding is noted: a menu already open shows it. */
export const onSetup = (f: () => void): void => void heard.add(f);
