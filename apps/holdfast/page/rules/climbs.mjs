// node climbs.mjs: poses the standing body of src/hitbox.rs through each climb and vault, and writes the poses there as CLIMBS.
// Every shape keeps its size: the trunk sinks and tips ahead over the hips, the knees bend under it,
// both hands reach for the wall's top, and the right foot is lifted over it while the left one still hangs behind.
import { readFileSync, writeFileSync } from "node:fs";
import { Quaternion, Vector3 } from "three";

const FILE = new URL("src/hitbox.rs", import.meta.url);
/** How far the hips sink (m) and the trunk tips (radians), how high a foot is lifted, how far the left one
 *  hangs below the climbing feet first, and how high over them the hands reach (m). */
const CLIMBS = [
  { name: "over a low wall", points: 16, sink: 0.2, tip: 0.3, lift: 0.3, hang: 0.15, reach: 0.9 },
  { name: "over a waist-high wall", points: 16, sink: 0.3, tip: 0.5, lift: 0.3, hang: 0.2, reach: 0.7 },
  { name: "over a head-high wall", points: 31, sink: 0, tip: 0.1, lift: 0.3, hang: 0, reach: 1.6 },
];
const [HEAD, STOMACH, ARMS, LEGS] = [0, 3, [4, 6], [8, 10]];

let source = readFileSync(FILE, "utf8");
const from = source.indexOf("    // stand\n");
if (from < 0) throw new Error("src/hitbox.rs has no standing set");
const STAND = [...source.slice(from).matchAll(/\[(-?[\d.]+(?:, -?[\d.]+){6})\]/g)].slice(0, 12).map((m) => {
  const n = m[1].split(",").map(Number);
  return { a: new Vector3(...n.slice(0, 3)), b: new Vector3(...n.slice(3, 6)), r: n[6] };
});

const ease = (from, to, u) => {
  const t = Math.min(1, Math.max(0, (u - from) / (to - from)));
  return t * t * (3 - 2 * t);
};
/** In from 0 to 1 between the first two moments, and out again between the last two. */
const during = (u, [a, b, c, d]) => ease(a, b, u) * (1 - ease(c, d, u));
// Right, up and ahead are x, y and z here: tipping ahead turns up into ahead.
const RIGHT = new Vector3(1, 0, 0);
const turn = (shapes, about, q) => {
  for (const s of shapes) for (const p of [s.a, s.b]) p.sub(about).applyQuaternion(q).add(about);
};
const between = (was, is) => new Quaternion().setFromUnitVectors(was.clone().normalize(), is.clone().normalize());

function pose({ sink, tip, lift, hang, reach }, u) {
  const body = STAND.map(({ a, b, r }) => ({ a: a.clone(), b: b.clone(), r }));
  const trunk = body.slice(HEAD, LEGS[0]);
  const low = during(u, [0, 0.4, 0.65, 1]);
  const hips = body[STOMACH].a.clone().add(body[STOMACH].b).multiplyScalar(0.5);
  turn(trunk, hips, new Quaternion().setFromAxisAngle(RIGHT, tip * low));
  const move = new Vector3(0, -sink * low, 0);
  for (const s of trunk) for (const p of [s.a, s.b]) p.add(move);

  for (const arm of ARMS) {
    const [upper, fore] = body.slice(arm, arm + 2), shoulder = upper.a.clone();
    const wall = new Vector3(shoulder.x, reach, 0.55).sub(shoulder);
    const to = between(fore.b.clone().sub(shoulder), wall);
    turn([upper, fore], shoulder, new Quaternion().slerp(to, during(u, [0, 0.25, 0.45, 0.85])));
  }

  LEGS.forEach((leg, k) => {
    const [thigh, shin] = body.slice(leg, leg + 2), after = k ? 0 : 0.2;
    const knee = thigh.b.clone().add(shin.a).multiplyScalar(0.5), hip = thigh.a.clone(), ankle = shin.b.clone();
    const [long, short] = [hip.distanceTo(knee), knee.distanceTo(ankle)];
    const hipNow = hip.clone().add(move);
    const up = lift * during(u, [0.05 + after, 0.35 + after, 0.5 + after, 0.8 + after]);
    const down = k ? 0 : hang * during(u, [0, 0.3, 0.35, 0.6]);
    const ankleNow = ankle.clone().add(new Vector3(0, up - down, -down));
    const line = ankleNow.clone().sub(hipNow), far = Math.min(line.length(), long + short);
    line.normalize();
    // The knee stands out ahead of the line from hip to ankle, as far as the two bones' lengths make it.
    const along = (long * long - short * short + far * far) / (2 * far);
    const out = new Vector3(0, 0, 1).addScaledVector(line, -line.z).normalize();
    const was = knee.clone().sub(hip), bend = Math.sqrt(Math.max(0, long * long - along * along));
    const kneeNow = hipNow.clone().addScaledVector(line, along).addScaledVector(out, bend);
    const shinWas = ankle.clone().sub(knee);
    turn([thigh], hip, between(was, kneeNow.clone().sub(hipNow)));
    turn([shin], knee, between(shinWas, ankleNow.clone().sub(kneeNow)));
    for (const p of [thigh.a, thigh.b]) p.add(hipNow).sub(hip);
    for (const p of [shin.a, shin.b]) p.add(kneeNow).sub(knee);
  });
  return body;
}

const fixed = (x) => (Math.abs(x) < 0.0005 ? 0 : x).toFixed(3);
const rows = CLIMBS.flatMap((climb) =>
  Array.from({ length: climb.points }, (_, k) => {
    const body = pose(climb, k / (climb.points - 1));
    const lines = body.map(({ a, b, r }) => `        [${[...a, ...b, r].map(fixed).join(", ")}],\n`);
    return `${k ? "" : `    // ${climb.name}\n`}    [\n${lines.join("")}    ],\n`;
  }),
);
const start = source.indexOf("const CLIMBS:"), end = source.indexOf("];\n", start);
source = `${source.slice(0, start)}const CLIMBS: [[[f64; 7]; SHAPES]; ${rows.length}] = [\n${rows.join("")}${source.slice(end)}`;
writeFileSync(FILE, source);
