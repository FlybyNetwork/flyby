import { afterAll, beforeAll, describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import * as THREE from "three/webgpu";
import { headTop, markAt } from "./mateMarks.ts";

describe("the mark over a player", () => {
  const camera = new THREE.PerspectiveCamera(60, 2, 0.1, 500);
  camera.position.set(0, 1.6, 0);
  camera.lookAt(0, 1.6, -10);
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  it("sits above the head of one in front, in the middle of the screen across", () => {
    const m = markAt({ at: [0, 0, -10], eye: 1.6, name: "a", seat: 0 }, camera, 1000, 500)!;
    expect(m.x).toBeCloseTo(500, 3);
    expect(m.y).toBeLessThan(250);
    expect(m.far).toBeCloseTo(Math.hypot(10, 0.15), 5);
  });
  it("is to the right for one to the right, and none for one behind", () => {
    expect(markAt({ at: [3, 0, -10], eye: 1.6, name: "a", seat: 0 }, camera, 1000, 500)!.x).toBeGreaterThan(500);
    expect(markAt({ at: [0, 0, 10], eye: 1.6, name: "a", seat: 0 }, camera, 1000, 500)).toBeNull();
  });
  it("sits 6 px over the head on screen at every range", () => {
    const v = new THREE.Vector3();
    for (const far of [4, 5, 10, 50, 110, 200]) {
      const m = markAt({ at: [2, 0, -far], eye: 1.6, name: "a", seat: 0 }, camera, 1600, 900)!;
      v.set(2, 1.75, -far).project(camera);
      const head = (0.5 - v.y * 0.5) * 900;
      expect(head - m.y, `${far} m`).toBeCloseTo(6, 3);
    }
  });
  // The neck and head joints of a drawn soldier (UE5 mannequin, m above the feet, the body facing +z), and the top of
  // its helmet as drawn.
  const STANCES = {
    standing: { neck: [0, 1.5, 0.02], head: [0, 1.6, 0.04], crown: 1.83 },
    crouched: { neck: [0, 1.0, 0.18], head: [0, 1.08, 0.24], crown: 1.29 },
  };
  it("finds the top of a drawn head standing and crouched, within 3 cm", () => {
    for (const [stance, j] of Object.entries(STANCES))
      expect(Math.abs(headTop(j.neck, j.head, [0, 0, 0])[1] - j.crown), stance).toBeLessThan(0.03);
  });
  it("puts the tip just over the drawn head, standing or crouched, at 2, 4 and 8 m, whatever the eye says", () => {
    const cam = new THREE.PerspectiveCamera(70, 16 / 9, 0.05, 500),
      v = new THREE.Vector3();
    cam.position.set(0, 1.62, 0);
    for (const [stance, j] of Object.entries(STANCES))
      for (const far of [2, 4, 8]) {
        const at: [number, number, number] = [0.4, 0, -far],
          top = headTop(
            j.neck.map((c, i) => c + at[i]),
            j.head.map((c, i) => c + at[i]),
            [0, 0, 0],
          );
        cam.lookAt(at[0], j.crown - 0.3, at[2]);
        cam.updateMatrixWorld();
        // The sim's eye is a standing one's: the eye eases between stances, and the body drawn need not match it.
        const m = markAt({ at, eye: 1.62, name: "a", seat: 0, top }, cam, 1600, 900)!;
        // The drawn crown, over the middle of the skull.
        v.set(top[0], j.crown, top[2]).project(cam);
        const crown = (0.5 - v.y * 0.5) * 900;
        // 6 px over the head as worked out from the joints, which is within 3 cm of the drawn crown.
        expect(crown - m.y, `${stance} at ${far} m`).toBeGreaterThan(4);
        expect(crown - m.y, `${stance} at ${far} m`).toBeLessThan(8.5);
      }
  });
});

// The few DOM calls the marks make, kept as plain state to read back.
// Layout reads are counted: the marks make none. A canvas measures a name 7 px a character.
let layoutReads = 0,
  measured = 0;
class El {
  className = "";
  textContent = "";
  innerHTML = "";
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  children: El[] = [];
  get offsetWidth() {
    layoutReads++;
    return 150;
  }
  get offsetHeight() {
    layoutReads++;
    return 41;
  }
  getBoundingClientRect() {
    layoutReads++;
    return { left: 0, top: 0, width: 150, height: 41 };
  }
  getContext() {
    return {
      font: "",
      measureText: (t: string) => {
        measured++;
        return { width: t.length * 7 };
      },
    };
  }
  readonly classes = new Set<string>();
  readonly classList = {
    toggle: (c: string, on: boolean) => {
      if (on) this.classes.add(c);
      else this.classes.delete(c);
      return on;
    },
    contains: (c: string) => this.classes.has(c),
  };
  append(...c: El[]) {
    this.children.push(...c);
  }
  insertAdjacentHTML() {}
}
describe("the marks on screen", () => {
  const g = globalThis as Record<string, unknown>,
    saved = { document: g.document, innerWidth: g.innerWidth, innerHeight: g.innerHeight };
  const doc = { head: new El(), body: new El(), createElement: () => new El() };
  beforeAll(() => {
    g.document = doc;
    g.innerWidth = 1600;
    g.innerHeight = 900;
  });
  afterAll(() => Object.assign(g, saved));
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 500);
  camera.position.set(0, 1.6, 0);
  camera.lookAt(0, 1.6, -10);
  camera.updateMatrixWorld();

  it("the layers from the back: the picture, the full-screen tints, the HUD blocks, the breath bar and the death note, the side banner and the death screen", () => {
    const src = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");
    const z = (file: string, sel: string) => Number(new RegExp(`\\.${sel}\\{[^}]*z-index:(\\d+)`).exec(src(file))?.[1]);
    const play = src("./playMode.ts"),
      noteZ = (name: string) => Number(new RegExp(`${name} =\\s*'[^']*z-index:(\\d+)`).exec(play)?.[1]);
    const stack = [
      ["tints", z("./visorHud.ts", "hf-tint")],
      ["HUD blocks", z("./visorHud.ts", "hf-v")],
      ["breath bar", z("./breathBar.ts", "hf-breath")],
      ["death note", noteZ("DOWN_STYLE")],
      ["side banner", z("./sideNote.ts", "hf-side-note")],
      ["death screen", z("./fightScreen.ts", "hf-fs")],
    ] as const;
    for (const [what, at] of stack) expect(at, what).toBeGreaterThan(0);
    expect(play, "the note is hidden until it has something to say").toMatch(/DOWN_STYLE =\s*'[^']*display:none/);
    const at = Object.fromEntries(stack);
    expect(at["HUD blocks"], "the tints stain the picture, not the HUD").toBeGreaterThan(at.tints);
    for (const k of ["breath bar", "death note"] as const) {
      expect(at[k], `${k} over the HUD blocks`).toBeGreaterThan(at["HUD blocks"]);
      expect(at[k], `${k} under the death screen`).toBeLessThan(at["death screen"]);
    }
    expect(at["side banner"]).toBeGreaterThan(at["breath bar"]);
    // The red hurt edge and the low-health tint are in the tint layer, not the HUD's.
    const visor = src("./visorHud.ts");
    expect(visor).toMatch(/\.hf-tint \.edge\{/);
    expect(visor).toMatch(/\.hf-tint \.crit\{/);
    expect(visor).not.toMatch(/\.hf-v \.(edge|crit)\{/);
    // Every red drawn full-screen is in the tint layer: the hurt arcs with their wash too.
    expect(visor).toMatch(/stage\(centre\(\), "hf-v-mid", tint\)/);
  });
});
