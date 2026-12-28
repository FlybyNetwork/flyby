import * as THREE from "three/webgpu";

type N = any; // eslint-disable-line @typescript-eslint/no-explicit-any
export type V = number[] | THREE.Matrix4;
// What a shader function asks of its builder.
const BUILDER = { renderer: { coordinateSystem: THREE.WebGPUCoordinateSystem } };
/** One pixel of a draw: its place on a `size` screen, its uv, what every texture reads, and nodes given outright. */
export interface At {
  pixel?: [number, number];
  size?: [number, number];
  uv?: [number, number];
  texture?: number[];
  nodes?: Map<unknown, V>;
}

const smooth = (a: number, b: number, x: number) => {
  const t = THREE.MathUtils.clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Works out on the CPU the few kinds of node the gun's pictures are made of, at one pixel; tests only. */
export function runNode(n: N, at: At): V {
  const go = (m: N): V => runNode(m, at),
    each = (f: (...x: number[]) => number, ...vs: number[][]) => {
      const k = Math.max(...vs.map((v) => v.length));
      return Array.from({ length: k }, (_, i) => f(...vs.map((v) => v[v.length === 1 ? 0 : i])));
    };
  const given = at.nodes?.get(n);
  if (given) return given;
  if (n.isShaderCallNodeInternal) return go(n.shaderNode.jsFunc(n.rawInputs, BUILDER));
  if (n.type === "TextureSizeNode") return [...at.size!];
  if (n.isTextureNode) return at.texture ?? [1, 1, 1, 1];
  if (n.isConstNode || n.isUniformNode) {
    const v = n.value;
    if (v instanceof THREE.Matrix4) return v;
    if (typeof v === "number" || typeof v === "boolean") return [Number(v)];
    if (v?.toArray) return v.toArray();
    throw new Error(`value of ${n.type}: ${String(v)}`);
  }
  if (n.type === "ScreenNode")
    return n.scope === "size"
      ? [...at.size!]
      : n.scope === "uv"
        ? at.pixel!.map((x, i) => x / at.size![i])
        : [...at.pixel!];
  if (n.type === "AttributeNode" && n._attributeName === "uv") return [...at.uv!];
  if (n.type === "SplitNode") {
    const v = go(n.node) as number[];
    return [...n.components].map((c: string) => v["xyzw".includes(c) ? "xyzw".indexOf(c) : "rgba".indexOf(c)]);
  }
  if (n.type === "JoinNode") return n.nodes.flatMap((m: N) => go(m) as number[]);
  if (n.type === "ConvertNode") {
    const v = go(n.node) as number[],
      k = { float: 1, vec2: 2, vec3: 3, vec4: 4 }[n.convertTo as string] ?? v.length;
    return v.length === 1 ? Array(k).fill(v[0]) : v.slice(0, k);
  }
  if (n.type === "MathNode") {
    const a = go(n.aNode) as number[],
      b = () => go(n.bNode) as number[],
      c = () => go(n.cNode) as number[];
    switch (n.method) {
      case "max":
        return each(Math.max, a, b());
      case "min":
        return each(Math.min, a, b());
      case "length":
        return [Math.hypot(...a)];
      case "normalize":
        return a.map((x) => x / Math.hypot(...a));
      case "cross": {
        const d = b();
        return [a[1] * d[2] - a[2] * d[1], a[2] * d[0] - a[0] * d[2], a[0] * d[1] - a[1] * d[0]];
      }
      case "oneMinus":
        return a.map((x) => 1 - x);
      case "negate":
        return a.map((x) => -x);
      case "abs":
        return a.map(Math.abs);
      case "floor":
        return a.map(Math.floor);
      case "sin":
        return a.map(Math.sin);
      case "cos":
        return a.map(Math.cos);
      case "atan":
        return n.bNode ? each(Math.atan2, a, b()) : a.map(Math.atan);
      case "mix":
        return each((x, y, t) => x + (y - x) * t, a, b(), c());
      case "fract":
        return a.map((x) => x - Math.floor(x));
      case "all":
        return [+a.every(Boolean)];
      case "sqrt":
        return a.map(Math.sqrt);
      // One pixel has no neighbours: taken as a thousandth, about a pixel of a lens 500 px across.
      case "fwidth":
        return a.map(() => 1e-3);
      case "step":
        return each((edge, x) => (x < edge ? 0 : 1), a, b());
      case "clamp":
        return each((x, lo, hi) => THREE.MathUtils.clamp(x, lo, hi), a, b(), c());
      case "smoothstep":
        return each(smooth, a, b(), c());
    }
    throw new Error(`math ${n.method}`);
  }
  if (n.type === "ConditionalNode") return (go(n.condNode) as number[])[0] ? go(n.ifNode) : go(n.elseNode);
  if (n.type === "OperatorNode") {
    const a = go(n.aNode),
      b = n.bNode ? go(n.bNode) : [0];
    if (a instanceof THREE.Matrix4)
      return new THREE.Vector4()
        .fromArray(b as number[])
        .applyMatrix4(a)
        .toArray();
    const f = {
      "+": (x: number, y: number) => x + y,
      "-": (x: number, y: number) => x - y,
      "*": (x: number, y: number) => x * y,
      "/": (x: number, y: number) => x / y,
      "%": (x: number, y: number) => x % y,
      "<": (x: number, y: number) => +(x < y),
      ">": (x: number, y: number) => +(x > y),
      "<=": (x: number, y: number) => +(x <= y),
      ">=": (x: number, y: number) => +(x >= y),
      "==": (x: number, y: number) => +(x === y),
      "&&": (x: number, y: number) => +(!!x && !!y),
      "||": (x: number, y: number) => +(!!x || !!y),
      "!": (x: number) => +!x,
    }[n.op as string];
    if (!f) throw new Error(`operator ${n.op}`);
    return each(f, a as number[], b as number[]);
  }
  if (n.node) return go(n.node);
  throw new Error(`node ${n.type}`);
}
