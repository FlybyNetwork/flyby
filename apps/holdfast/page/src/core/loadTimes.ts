// What a load spends its time on: the loading screen's phases one after another, pieces that run beside them (a pack's
// download and unpacking, the rules' compile), and the files fetched by group.

export interface Span {
  name: string;
  from: number;
  to: number;
}
export interface Group {
  group: string;
  files: number;
  wire: number;
  body: number;
  from: number;
  to: number;
}
export type Fetched = Pick<
  PerformanceResourceTiming,
  "name" | "startTime" | "responseEnd" | "transferSize" | "encodedBodySize" | "decodedBodySize"
>;
export type LoadEnd = "played" | "failed";
export interface LoadReport {
  visit: "first" | "repeat";
  end: LoadEnd;
  totalMs: number;
  hiddenMs: number;
  phases: Span[];
  beside: Span[];
  groups: Group[];
  lines: string[];
}

const phases: Span[] = [],
  beside: Span[] = [],
  hidden: Span[] = [];
let open: { name: string; from: number } | null = null,
  hiddenFrom = NaN;

/** Ends the phase under way and starts `name`; '' only ends it. */
export function loadPhase(name: string, now = performance.now()): void {
  if (open) phases.push({ name: open.name, from: open.from, to: now });
  open = name ? { name, from: now } : null;
}

/** The tab hidden or shown again: a hidden tab draws no frames and runs its timers late, so its load reads long. */
export function loadHidden(isHidden: boolean, now = performance.now()): void {
  if (isHidden && Number.isNaN(hiddenFrom)) hiddenFrom = now;
  else if (!isHidden && !Number.isNaN(hiddenFrom)) {
    hidden.push({ name: "hidden", from: hiddenFrom, to: now });
    hiddenFrom = NaN;
  }
}

/** The hidden stretches from the browser's record of the tab's visibility since the page began, in place of those heard. */
export function loadVisibility(entries: readonly { name: string; startTime: number }[]): void {
  hidden.length = 0;
  hiddenFrom = NaN;
  for (const e of [...entries].sort((a, b) => a.startTime - b.startTime)) loadHidden(e.name === "hidden", e.startTime);
}

/** Whether a load is under way: begun and not yet ended. */
export const loadOpen = (): boolean => open !== null;

/** A piece that runs beside the phases. */
export function loadSpan(name: string, from: number, to = performance.now()): void {
  beside.push({ name, from, to });
}

/** What a file is for, from its path. */
export function groupOf(path: string): string {
  if (path.startsWith("/packs/")) return "packs";
  if (path.endsWith(".wasm")) return "rules";
  if (/^\/(world|terrain)\//.test(path)) return "world";
  if (path.startsWith("/textures/")) return "textures";
  if (path.startsWith("/audio/")) return "sounds";
  if (/^\/(models|anim|hud|fonts)\//.test(path)) return "models";
  if (/\.(js|ts|css|mjs)$/.test(path) || /^\/(assets|src|node_modules|@)/.test(path)) return "code";
  return "other";
}

/** The same origin's files by group: how many, bytes over the wire and unpacked, and when the first began and the last ended. */
export function groupFetched(entries: readonly Fetched[], origin: string): Group[] {
  const by = new Map<string, Group>();
  for (const e of entries) {
    const url = new URL(e.name, origin);
    if (url.origin !== origin) continue;
    const name = groupOf(url.pathname),
      g = by.get(name) ?? { group: name, files: 0, wire: 0, body: 0, from: Infinity, to: 0 };
    g.files++;
    g.wire += e.transferSize;
    g.body += e.decodedBodySize;
    g.from = Math.min(g.from, e.startTime);
    g.to = Math.max(g.to, e.responseEnd);
    by.set(name, g);
  }
  return [...by.values()].sort((a, b) => b.wire - a.wire || b.body - a.body);
}

/** A first visit fetches a real share of what it unpacks over the network; a repeat takes it from the cache. */
export const visitKind = (groups: readonly Group[]): "first" | "repeat" => {
  const wire = sumOf(groups, (g) => g.wire),
    body = sumOf(groups, (g) => g.body);
  return body > 0 && wire > body * 0.1 ? "first" : "repeat";
};

const sumOf = <T>(list: readonly T[], of: (x: T) => number): number => list.reduce((n, x) => n + of(x), 0);

const mb = (n: number) => (n / 1e6).toFixed(1),
  ms = (n: number) => Math.round(n);

/** The load as lines, from the phases, spans and hidden time kept so far and the files given; `end` says how it ended. */
export function loadReport(
  entries: readonly Fetched[],
  origin: string,
  end: LoadEnd = "played",
  at = { phases, beside, hidden, hiddenFrom },
): LoadReport {
  const groups = groupFetched(entries, origin),
    visit = visitKind(groups);
  const endMs = at.phases.length ? at.phases[at.phases.length - 1].to : 0;
  // Time waiting at the front door (the `lobby` phase) is the player's, not the load's: it is said apart.
  const door = at.phases.filter((p) => p.name === "lobby"),
    doorMs = sumOf(door, (p) => p.to - p.from),
    totalMs = endMs - doorMs;
  const spans = Number.isNaN(at.hiddenFrom)
    ? at.hidden
    : [...at.hidden, { name: "hidden", from: at.hiddenFrom, to: endMs }];
  const within = (s: Span, from: number, to: number) => Math.max(0, Math.min(s.to, to) - Math.max(s.from, from));
  const hiddenMs = sumOf(spans, (s) => within(s, 0, endMs) - sumOf(door, (d) => within(s, d.from, d.to)));
  const ended = end === "played" ? "to play" : "then failed";
  const lines = [
    `load ${visit} visit: ${(totalMs / 1000).toFixed(1)} s ${ended}${door.length ? ` (${(doorMs / 1000).toFixed(1)} s at the door besides)` : ""}, ${mb(sumOf(groups, (g) => g.wire))} MB over the wire; tab ${hiddenMs > 0 ? `hidden ${(hiddenMs / 1000).toFixed(1)} s of it` : "shown throughout"}`,
    `load phases, ms: ${at.phases.map((p) => `${p.name} ${ms(p.to - p.from)}`).join(", ")}`,
    ...groups.map(
      (g) =>
        `load files ${g.group}: ${g.files}, ${mb(g.wire)} MB over the wire, ${mb(g.body)} MB unpacked, ${ms(g.from)} to ${ms(g.to)} ms`,
    ),
  ];
  // Pieces beside the phases by their first word (a pack's name): when they ran and what each took.
  const by = new Map<string, Span[]>();
  for (const s of at.beside) {
    const k = s.name.split(" ")[0];
    by.set(k, [...(by.get(k) ?? []), s]);
  }
  for (const [k, list] of by) {
    lines.push(
      `load ${k}: ${ms(Math.min(...list.map((s) => s.from)))} to ${ms(Math.max(...list.map((s) => s.to)))} ms; ${list.map((s) => `${s.name.slice(k.length + 1) || k} ${ms(s.to - s.from)}`).join(", ")}`,
    );
  }
  return { visit, end, totalMs, hiddenMs, phases: [...at.phases], beside: [...at.beside], groups, lines };
}
