import { getHeapSnapshot, promiseHooks } from "node:v8";

/** Keeps every promise that isn't settled yet, or the memory of one that nobody can settle any more is cleared, and with it who waits for it. */
const pending = new Set<Promise<unknown>>();
const letGo = promiseHooks.createHook({ init: (promise) => void pending.add(promise), settled: (promise) => void pending.delete(promise) });

/** The async functions of ours that are under way since this file was loaded, each with its place. Read out of the heap, as Node lists only
 * timers, sockets and the like, and not who waits for a promise. Names and places only: what else is in the heap can be secret. */
export async function underWay() {
  letGo();
  let text = "";
  for await (const part of getHeapSnapshot().setEncoding("utf8")) text += part;
  const { snapshot: { meta }, nodes, edges, strings, locations } = JSON.parse(text) as
    { snapshot: { meta: { node_fields: string[]; edge_fields: string[]; node_types: [string[]] } }; nodes: number[]; edges: number[]; strings: string[]; locations: number[] };
  const [perNode, perEdge] = [meta.node_fields.length, meta.edge_fields.length];
  const [name, count] = [meta.node_fields.indexOf("name"), meta.node_fields.indexOf("edge_count")];
  const first = new Map<number, number>();
  for (let node = 0, edge = 0; node < nodes.length; node += perNode) {
    first.set(node, edge);
    edge += nodes[node + count]! * perEdge;
  }
  const to = (node: number | undefined, what: string) => {
    if (node === undefined) return;
    const from = first.get(node)!;
    for (let edge = from; edge < from + nodes[node + count]! * perEdge; edge += perEdge) if (strings[edges[edge + 1]!] === what) return edges[edge + 2];
  };
  const lines = new Map<number, number>();
  for (let i = 0; i < locations.length; i += 4) lines.set(locations[i]!, locations[i + 2]! + 1);
  const found = new Map<string, number>();
  for (const node of first.keys()) {
    if (!["Generator", "AsyncGenerator"].includes(strings[nodes[node + name]!]!)) continue;
    const run = to(node, "function");
    const script = to(to(to(run, "shared"), "script"), "name");
    const file = script === undefined ? undefined : /\/((?:gateway|sdk|apps)\/(?!.*node_modules).*)$/.exec(strings[nodes[script + name]!]!)?.[1];
    const called = strings[nodes[run! + name]!];
    // One without a name in the first line is the file itself.
    if (!file || (!called && lines.get(run!) === 1)) continue;
    const place = `${called} (${file}:${lines.get(run!)})`.trim();
    found.set(place, (found.get(place) ?? 0) + 1);
  }
  return [...found].map(([place, times]) => (times > 1 ? `${times} × ${place}` : place));
}
