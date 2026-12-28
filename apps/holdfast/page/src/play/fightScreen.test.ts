import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { BREATH, FEED_S, feedGun, FightView, HURT_S, type FeedLine } from "../net/fight.ts";
import type { MatchEvent, NetClient } from "../net/client.ts";
import { NO_WEAPON, TICK_RATE, type Score } from "../net/protocol.ts";
import { type Strip } from "../net/scoreboard.ts";
import { FEED_IN_MS, FEED_OUT_MS, fightScreen } from "./fightScreen.ts";

// A packed picture's object URL stands for its own path here: the packs load only in a browser (src/core/packs.ts).
vi.mock("../core/packs.ts", () => ({ packedPicture: (id: string) => id }));

// The few DOM calls the fight screen makes, kept as plain state to read back: no DOM library is in the repo.
class El {
  className = "";
  private text = "";
  writes = 0;
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  children: (El | string)[] = [];
  dips = 0;
  readonly classes = new Set<string>();
  readonly classList = {
    add: (c: string) => {
      this.classes.add(c);
    },
    remove: (c: string) => {
      this.classes.delete(c);
    },
    contains: (c: string) => this.classes.has(c),
    toggle: (c: string, on = !this.classes.has(c)) => {
      if (on) this.classes.add(c);
      else this.classes.delete(c);
      return on;
    },
  };
  get textContent() {
    return this.text;
  }
  set textContent(t: string) {
    this.text = t;
    this.writes++;
  }
  append(...c: (El | string)[]) {
    this.children.push(...c);
  }
  replaceChildren(...c: (El | string)[]) {
    this.children = c;
  }
  get firstChild() {
    return this.children[0];
  }
  /** The dip's moments as update stepped it, in ms; null once ended. */
  dipAt: (number | null)[] = [];
  dipKeys: { opacity: number }[][] = [];
  dipOpts: { duration: number }[] = [];
  animate(keys: { opacity: number }[], opts: { duration: number }) {
    this.dips++;
    this.dipKeys.push(keys);
    this.dipOpts.push(opts);
    const at = this.dipAt;
    return {
      pause() {},
      cancel() {
        at.push(null);
      },
      set currentTime(t: number) {
        at.push(t);
      },
    };
  }
  remove() {}
  insertBefore(e: El, ref: El | null) {
    this.children.splice(ref ? this.children.indexOf(ref) : this.children.length, 0, e);
  }
  find(cls: string): El {
    return this.children.find((c): c is El => c instanceof El && c.className === cls)!;
  }
}
const g = globalThis as Record<string, unknown>,
  saved = { document: g.document, innerHeight: g.innerHeight };
const doc = { head: new El(), body: new El(), createElement: () => new El() };
beforeAll(() => {
  g.document = doc;
  g.innerHeight = 900;
});
afterAll(() => {
  g.document = saved.document;
  g.innerHeight = saved.innerHeight;
});

const SEAT = 0,
  KILLER = 3;
const score = (seat: number): Score => ({
  who: seat,
  seat,
  kills: 0,
  deaths: 0,
  assists: 0,
  team: null,
  number: null,
  bot: false,
  ping: null,
  finish: null,
  inPlay: false,
  name: `p${seat}`,
});
const killEv = (victim: number, killer: number | null, weapon: number, head = false, tick = 0) =>
  ({
    kind: "kill",
    killer,
    victim,
    weapon,
    head,
    tick,
    assist: null,
    by: killer === null ? null : score(killer),
    of: score(victim),
    with: null,
  }) as unknown as MatchEvent;
const client = (evs: MatchEvent[]) =>
  ({
    matchEvents: evs,
    seat: SEAT,
    matchState: null,
    tick: 0,
    serverTick: 0,
    scoreboard: { at: () => null },
    zone: null,
  }) as unknown as Pick<NetClient, "matchEvents" | "seat" | "matchState" | "tick" | "serverTick" | "scoreboard">;

const hud = () => {
  const strips: (Strip | null)[] = [],
    lines: FeedLine[] = [],
    box = new El(),
    fitted: unknown[] = [];
  return {
    strips,
    lines,
    box,
    fitted,
    feedBox: box as unknown as HTMLElement,
    fitFeed: (d: HTMLElement) => {
      fitted.push(d);
    },
    strip: (x: Strip | null) => {
      strips.push(x);
    },
    feedLine: (l: FeedLine) => {
      lines.push(l);
      const e = Object.assign(new El(), { line: l });
      (e as unknown as { remove: () => void }).remove = () => {
        box.children.splice(box.children.indexOf(e), 1);
      };
      return e as unknown as HTMLElement;
    },
    hurt: () => {},
  };
};

describe("the fight screen through a death", () => {
  it("the beat in grey, the cut to the replay, the cut back; the gun of this kill only", () => {
    const s = fightScreen(hud()),
      f = new FightView(),
      body = doc.body,
      root = body.children.find((c): c is El => c instanceof El && c.className === "hf-fs")!;
    const dim = root.find("hf-dim"),
      vig = body.find("hf-vig"),
      veil = root.find("hf-veil"),
      gun = root.find("hf-dead").children[2] as El;
    let now = 1000;
    const frame = (evs: MatchEvent[] = [], dead = f.dead) => {
      f.read(client(evs), now, dead);
      s.update(f, 0, now, () => {});
      now += 16;
    };
    frame([], false);
    expect([body.classList.contains("hf-dying"), dim.style.display ?? "none"]).toEqual([false, "none"]);

    // An earlier death by another gun, then back.
    frame([killEv(SEAT, KILLER, 1)], true);
    frame([{ kind: "back", seat: SEAT, tick: 1, at: [0, 0, 0] } as MatchEvent], false);
    frame([], false);
    expect(body.classList.contains("hf-dying")).toBe(false);
    const dips = veil.dips;

    // The beat: the player's own eyes in grey with the red edge; the hit itself is the cut, with no dip.
    frame([killEv(SEAT, KILLER, 0, true)], true);
    expect(body.classList.contains("hf-dying"), "grey").toBe(true);
    expect(dim.style.display, "red edge").toBe("block");
    expect(veil.dips, "no dip into the beat").toBe(dips);
    expect(gun.textContent, "this kill's gun").toBe(feedGun({ weapon: 0, head: true }));
    // Five other kills push the player's line out of the feed: the gun stays.
    for (let i = 0; i < 6; i++) frame([killEv(5, 6, 1)]);
    expect(
      f.feed.some((l: FeedLine) => l.mine === "victim"),
      "out of the feed",
    ).toBe(false);
    expect(gun.textContent).toBe(feedGun({ weapon: 0, head: true }));

    // The cut into the replay: the grey and its edge end there, with no transition left to run; one dip.
    s.killerCam(true);
    frame();
    expect(body.classList.contains("hf-dying")).toBe(false);
    expect(body.classList.contains("hf-cut"), "the canvas's filter transition held off at the cut").toBe(true);
    expect([dim.style.display, vig.style.display]).toEqual(["none", "block"]);
    expect(body.classList.contains("hf-replay"), "the minimap and compass put away").toBe(true);
    expect(veil.dips).toBe(dips + 1);
    // Stepped by the frame's clock, not the wall's: a stepped capture sees it as play does.
    expect(veil.dipAt.at(-1)).toBe(0);
    // From dark up to full white by about 0.2 s, clear by about 0.33 s.
    const keys = veil.dipKeys.at(-1)! as { opacity: number; backgroundColor?: string; offset?: number }[],
      ms = veil.dipOpts.at(-1)!.duration;
    expect(keys[0].backgroundColor, "it opens dark").toBe("#000");
    const white = keys.find((k) => k.backgroundColor === "#fff" && k.opacity === 1);
    expect(white, "a full white frame").toBeDefined();
    expect(white!.offset! * ms, "white by about 0.2 s").toBeGreaterThanOrEqual(150);
    expect(white!.offset! * ms).toBeLessThanOrEqual(240);
    expect(keys.at(-1)!.opacity).toBe(0);
    expect(ms, "clear by about 0.33 s").toBeGreaterThanOrEqual(300);
    expect(ms).toBeLessThanOrEqual(360);
    frame();
    expect(veil.dipAt.at(-1)).toBe(16);
    expect(body.classList.contains("hf-cut"), "and given back a frame later").toBe(false);

    // Back: the replay's look cleared, one more dip.
    s.killerCam(false);
    frame([{ kind: "back", seat: SEAT, tick: 2, at: [0, 0, 0] } as MatchEvent], false);
    frame([], false);
    expect([
      vig.style.display,
      body.classList.contains("hf-dying"),
      body.classList.contains("hf-cut"),
      body.classList.contains("hf-replay"),
    ]).toEqual(["none", false, false, false]);
    // The cut back to play is a hard cut: no dip.
    expect(veil.dips).toBe(dips + 1);
  });

  it("labels the replay: a Killcam title, a red Replay and the victim's name", () => {
    const s = fightScreen(hud()),
      f = new FightView(),
      root = doc.body.children.filter((c): c is El => c instanceof El && c.className === "hf-fs").at(-1)!;
    const kc = root.find("hf-kc");
    let now = 1000;
    const frame = (evs: MatchEvent[] = [], dead = f.dead) => {
      f.read(client(evs), now, dead);
      s.update(f, 0, now, () => {});
      now += 16;
    };
    const text = (e: El | string): string =>
      typeof e === "string" ? e : e.textContent + e.children.map(text).join("");
    frame([], false);
    frame([killEv(SEAT, KILLER, 0)], true);
    expect(kc.style.display ?? "none", "not in the player's own eyes").toBe("none");
    s.killerCam(true);
    frame();
    expect(kc.style.display).toBe("block");
    expect(text(kc)).toBe("KillcamReplayVictim: p0");
    const victim = (kc.children.at(-1) as El).children.at(-1) as El;
    expect(victim.className, "a typed name").toBe("");
    // With no score for the player, the feed's own fallback, drawn as a made name.
    frame([{ ...killEv(SEAT, KILLER, 0), of: null } as MatchEvent], true);
    expect([text(kc), victim.className]).toEqual(["KillcamReplayVictim: player", "made"]);
  });

  it("a Back within the flash: the hard cut back ends it, with no white over live play", () => {
    const s = fightScreen(hud()),
      f = new FightView(),
      body = doc.body,
      veil = body.children
        .filter((c): c is El => c instanceof El && c.className === "hf-fs")
        .at(-1)!
        .find("hf-veil");
    let now = 1000;
    const frame = (evs: MatchEvent[] = [], dead = f.dead) => {
      f.read(client(evs), now, dead);
      s.update(f, 0, now, () => {});
      now += 16;
    };
    frame([], false);
    frame([killEv(SEAT, KILLER, 0)], true);
    s.killerCam(true);
    frame();
    frame();
    const stepped = veil.dipAt.length;
    expect(veil.dipAt.at(-1), "the flash running").toBe(16);
    s.killerCam(false);
    frame([{ kind: "back", seat: SEAT, tick: 3, at: [0, 0, 0] } as MatchEvent], false);
    frame([], false);
    expect(veil.dipAt.slice(stepped), "cancelled at the cut back, never stepped again").toEqual([null]);
  });

  const css = () =>
    (doc.head.children as El[])
      .map((e) => e.textContent)
      .join("\n")
      .replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = (sel: RegExp) =>
    [...css().matchAll(/([^{}]+)\{([^}]*)\}/g)]
      .filter((m) => sel.test(m[1]))
      .map((m) => m[2])
      .join(";");
  it("the killed-by card stands at the bottom left on both sides of the cut, as wide as its words; the map, compass and score away through the death and the replay; the killer's health and ammo over the vignette", () => {
    const card = rules(/^\s*\.hf-dead\.kill\s*$/);
    expect(card).toMatch(/left:\s*\d(\.\d+)?vw/);
    expect(card, "over the health block").toMatch(/bottom:\s*1\d(\.\d+)?vh/);
    expect(card, "no empty panel").toMatch(/min-width:\s*0/);
    expect(rules(/\.hf-dead\.kill\.pic/), "nor with a picture").not.toMatch(/min-width/);
    expect(rules(/\.cam\s+\.hf-dead/), "not moved at the cut").toBe("");
    for (const on of ["dying", "replay"])
      for (const part of ["map", "top"])
        expect(rules(new RegExp(`body\\.hf-${on} #hf-v-${part}`)), `${on} ${part}`).toMatch(/display:\s*none/);
    // The HUD (visorHud.ts) is at z 4: the vignette under it, the fight screen over it.
    expect(Number(rules(/^\s*\.hf-vig\s*$/).match(/z-index:\s*(\d+)/)?.[1])).toBeLessThan(4);
    // The gun's picture is boxed clear of the name beside it, however long the gun.
    const px = (r: string, k: string) => Number(r.match(new RegExp(`(?:^|;)\\s*${k}:\\s*calc\\((\\d+)px`))?.[1]);
    const img = rules(/^\s*\.hf-dead img\s*$/),
      text = rules(/^\s*\.hf-dead\.kill\.pic\s*$/);
    expect(px(img, "left") + px(img, "width"), "the picture ends 12 px or more short of the name").toBeLessThanOrEqual(
      px(text, "padding-left") - 12,
    );
  });

  it("the card is the kill's: a wait with no kill keeps its notice in the middle", () => {
    const s = fightScreen(hud()),
      f = new FightView(),
      dead = (doc.body.children.filter((c) => c instanceof El && c.className === "hf-fs").at(-1) as El).find("hf-dead");
    f.read(client([]), 1000, true);
    s.update(f, 0, 1000, () => {});
    expect(dead.classes.has("kill")).toBe(false);
    f.read(client([killEv(SEAT, KILLER, 0)]), 1016, true);
    s.update(f, 0, 1016, () => {});
    expect(dead.classes.has("kill")).toBe(true);
  });

  it("while the replay runs the card never says the player is coming back: the seconds left, then that the replay's end is the Back", () => {
    const s = fightScreen(hud()),
      f = new FightView(),
      wait = () => s.deathLine()?.wait;
    f.read(client([killEv(SEAT, KILLER, 0)]), 1000, true);
    f.killBack = 3.5 * TICK_RATE;
    const at = (now: number) => {
      s.update(f, 0, now, () => {});
      return wait();
    };
    s.killerCam(true);
    expect([at(1600), at(3900)]).toEqual(["Back in 3 s", "Back in 1 s"]);
    expect(at(4200), "the last part second").toBe("Back after this");
    s.killerCam(false);
    expect(at(4300), "no replay").toBe("Coming back");
  });

  it('"You" stands over the player\'s body in the replay alone', () => {
    const s = fightScreen(hud()),
      f = new FightView(),
      root = doc.body.children.filter((c) => c instanceof El && c.className === "hf-fs").at(-1) as El,
      you = root.find("hf-you");
    const shown = () => (you.style.display === "block" ? you.style.transform : null);
    expect((you.children[0] as El).textContent).toBe("You");
    f.read(client([killEv(SEAT, KILLER, 0)]), 1000, true);
    s.update(f, 0, 1000, () => {});
    s.victimTag({ x: 10, y: 20 });
    expect(shown(), "the beat").toBeNull();
    s.killerCam(true);
    s.update(f, 0, 1016, () => {});
    s.victimTag({ x: 100.4, y: 50.6 });
    expect(shown()).toBe("translate(100px,51px)");
    s.victimTag(null);
    expect(shown(), "behind the camera").toBeNull();
  });

  it("a kill read too late for the feed names its own gun, not the last death's; a death no bullet made names none", () => {
    const s = fightScreen(hud()),
      f = new FightView(),
      root = doc.body.children.filter((c): c is El => c instanceof El && c.className === "hf-fs").at(-1)!;
    const gun = root.find("hf-dead").children[2] as El,
      dim = root.find("hf-dim");
    let now = 1000;
    const frame = (evs: MatchEvent[], dead: boolean) => {
      f.read(client(evs), now, dead);
      s.update(f, 0, now, () => {});
      now += 16;
    };
    frame([killEv(SEAT, KILLER, 1)], true);
    frame([{ kind: "back", seat: SEAT, tick: 1, at: [0, 0, 0] } as MatchEvent], false);
    frame([], false);
    // Read after a hidden stretch: not added to the feed.
    now += 5000;
    frame([killEv(SEAT, KILLER, 0)], true);
    expect(f.feed.at(-1)?.weapon, "the feed still ends on the last death").toBe(1);
    expect(gun.textContent).toBe(feedGun({ weapon: 0, head: false }));
    frame([{ kind: "back", seat: SEAT, tick: 2, at: [0, 0, 0] } as MatchEvent], false);
    frame([], false);
    // A fall credited to the last attacker.
    frame([killEv(SEAT, KILLER, NO_WEAPON)], true);
    expect(gun.textContent).toBe("");
    // Dead with no replay and then back: the grey ends at that cut as well.
    expect(dim.style.display).toBe("block");
    frame([{ kind: "back", seat: SEAT, tick: 3, at: [0, 0, 0] } as MatchEvent], false);
    expect([doc.body.classList.contains("hf-dying"), doc.body.classList.contains("hf-cut")]).toEqual([false, true]);
    frame([], false);
    expect(doc.body.classList.contains("hf-cut")).toBe(false);
  });
  it("dead with no kill heard is a plain dim: no grey, no red edge, and no cut flag when placed", () => {
    const s = fightScreen(hud()),
      f = new FightView(),
      root = doc.body.children.filter((c): c is El => c instanceof El && c.className === "hf-fs").at(-1)!;
    const dim = root.find("hf-dim");
    let now = 1000;
    const frame = (evs: MatchEvent[], dead: boolean) => {
      f.read(client(evs), now, dead);
      s.update(f, 0, now, () => {});
      now += 16;
    };
    frame([], true);
    expect([dim.style.display, dim.classList.contains("plain"), doc.body.classList.contains("hf-dying")]).toEqual([
      "block",
      true,
      false,
    ]);
    frame([], false);
    expect([dim.style.display, doc.body.classList.contains("hf-cut")]).toEqual(["none", false]);
    // A kill after that is the red and grey again.
    frame([killEv(SEAT, KILLER, 1)], true);
    expect([dim.classList.contains("plain"), doc.body.classList.contains("hf-dying")]).toEqual([false, true]);
    frame([{ kind: "back", seat: SEAT, tick: 1, at: [0, 0, 0] } as MatchEvent], false);
    frame([], false);
  });
});

describe("the dead screen, the board and what hides", () => {
  const last = (cls: string) =>
    doc.body.children.filter((c): c is El => c instanceof El && c.className === cls).at(-1)!;

  it("the dead panel gives way to the board, which is handed the same line, and comes back as the board goes; alive, neither", () => {
    const s = fightScreen(hud()),
      f = new FightView(),
      dead = last("hf-fs").find("hf-dead"),
      wait = dead.children[3] as El;
    let now = 1000;
    const frame = (evs: MatchEvent[], isDead: boolean, board = false, over: number | null = null) => {
      const m =
        over === null
          ? null
          : { kind: "matchState", over: true, ticksLeft: over * TICK_RATE, scores: [], teams: null, killLimit: 0 };
      f.read({ ...client(evs), matchState: m } as unknown as Parameters<FightView["read"]>[0], now, isDead);
      s.update(f, 0, now, () => {}, board);
      now += 16;
    };
    const shown = () => dead.style.display ?? "none";
    frame([], false);
    frame([], false, true);
    expect([shown(), s.deathLine()]).toEqual(["none", null]);
    frame([{ ...killEv(SEAT, KILLER, 0), back: 5 * TICK_RATE } as MatchEvent], true);
    const line = {
      how: "Killed by",
      by: { text: `p${KILLER}`, made: false },
      gun: feedGun({ weapon: 0, head: false }),
      wait: "Back in 5 s",
    };
    expect([shown(), s.deathLine()]).toEqual(["block", line]);
    frame([], true, true);
    expect([shown(), s.deathLine()], "the board up: the panel away, its line on the board").toEqual(["none", line]);
    now += 1000;
    frame([], true, true);
    expect([shown(), s.deathLine()?.wait], "the wait runs on under the board").toEqual(["none", "Back in 4 s"]);
    frame([], true);
    expect([shown(), wait.textContent], "the board down: the panel back, as the board had it").toEqual([
      "block",
      "Back in 4 s",
    ]);
    frame([], true, false, 9);
    expect([wait.textContent, s.deathLine()?.wait], "the match over: the next match in both").toEqual([
      "Next match in 0:09",
      "Next match in 0:09",
    ]);
    frame([{ kind: "back", seat: SEAT, tick: 1, at: [0, 0, 0] } as MatchEvent], false);
    frame([], false, true);
    frame([], false);
    expect([shown(), s.deathLine()], "back: neither the panel nor a line on the board").toEqual(["none", null]);
  });

  it("the return shield shows its time left and what ends it, not in red", () => {
    const s = fightScreen(hud()),
      f = new FightView(),
      down = last("hf-breath shield");
    const frame = () => {
      s.update(f, 0, 1000, () => {});
      return [down.style.display ?? "none", down.children[0] instanceof El ? down.children[0].textContent : ""];
    };
    f.shield = 2.5 * TICK_RATE;
    f.shieldFrom = 5 * TICK_RATE;
    expect(frame()).toEqual(["block", "Shielded 3 s · firing ends it"]);
    const track = down.children[1] as El;
    expect((track.children[0] as El).style.transform).toBe("scaleX(0.5)");
    f.shield = f.shieldFrom = 3 * TICK_RATE;
    expect(frame()).toEqual(["block", "Shielded 3 s · firing ends it"]);
    f.shield = 0;
    expect(frame()[0]).toBe("none");
  });

  it("dead: no hurt arc, no breath bar; a closed link takes the feed and the dead screen away", () => {
    const hurts: [number, number][] = [],
      h = {
        ...hud(),
        hurt: (i: number, k: number, deg: number) => {
          hurts[i] = [k, deg];
        },
      };
    const s = fightScreen(h),
      f = new FightView(),
      root = last("hf-fs"),
      dead = root.find("hf-dead");
    const air = last("hf-breath"),
      shown = (e: El) => e.style.display ?? "none";
    f.read(client([]), 1000, false);
    f.hurts[0].life = HURT_S;
    f.hurts[0].from = Math.PI / 2;
    f.breathUsed = BREATH / 2;
    s.update(f, 0, 1000, () => {});
    expect(hurts[0][0], "an arc toward the shot").toBe(1);
    expect(Math.abs(hurts[0][1])).toBe(90);
    expect(shown(air), "alive, up").toBe("block");
    f.read(client([killEv(SEAT, KILLER, 0)]), 1016, true);
    s.update(f, 0, 1016, () => {});
    expect(hurts[0], "no arc once killed").toEqual([0, 0]);
    expect([shown(air), shown(dead)], "dead, the bar away and the panel up").toEqual(["none", "block"]);
    expect(h.box.children.length, "the kill in the feed").toBe(1);
    // The link closes while dead: nothing more is heard, so no wait and no line is left up.
    f.end();
    s.update(f, 0, 1032, () => {});
    expect([shown(dead), s.deathLine(), doc.body.classList.contains("hf-dying")]).toEqual(["none", null, false]);
    expect((h.box.children[0] as El).classes.has("out"), "its line leaving").toBe(true);
    s.update(f, 0, 1032 + FEED_OUT_MS, () => {});
    expect(h.box.children.length).toBe(0);
  });
});

describe("the score strip at the top", () => {
  const teamScore = (seat: number, team: 0 | 1, kills: number): Score => ({
    who: seat,
    seat,
    kills,
    deaths: 0,
    assists: 0,
    team,
    number: 1,
    bot: false,
    ping: null,
    finish: null,
    inPlay: false,
    name: `p${seat}`,
  });

  it("hands the HUD the kills, the clock and how it is won; nothing under the board", () => {
    const h = hud(),
      s = fightScreen(h);
    const b = {
      scores: [
        { ...score(4), kills: 3 },
        { ...score(SEAT), kills: 2 },
      ],
      over: false,
      ticksLeft: 125 * TICK_RATE,
      killLimit: 20,
      heard: 1,
    };
    s.strip(b, SEAT, false);
    expect(h.strips.at(-1)).toMatchObject({ left: "You 2", mid: "2:05", right: "Top 3", goal: "first to 20" });
    s.strip(b, SEAT, true);
    expect(h.strips.at(-1), "under the board").toBe(null);
    s.strip({ ...b, over: true, ticksLeft: 9 * TICK_RATE, heard: 2 }, SEAT, false);
    expect(h.strips.at(-1)).toMatchObject({ mid: "Match over", goal: "" });
  });

  it("is worked out only when a new scoreboard is heard, and hands nothing on when what it says is the same", () => {
    const h = hud(),
      s = fightScreen(h);
    const b = {
      scores: [teamScore(SEAT, 0, 1)],
      teams: [3, 3] as [number, number],
      over: false,
      ticksLeft: 60 * TICK_RATE,
      killLimit: 50,
      heard: 5,
    };
    s.strip(b, SEAT, false);
    const n = h.strips.length;
    b.ticksLeft = 30 * TICK_RATE;
    for (let i = 0; i < 100; i++) s.strip(b, SEAT, false);
    expect(h.strips.length).toBe(n);
    b.ticksLeft = 60 * TICK_RATE;
    b.heard = 6;
    s.strip(b, SEAT, false);
    expect(h.strips.length).toBe(n);
    b.ticksLeft = 59 * TICK_RATE;
    b.heard = 7;
    s.strip(b, SEAT, false);
    expect([h.strips.length, h.strips.at(-1)?.mid, h.strips.at(-1)?.lead]).toEqual([n + 1, "0:59", null]);
  });

  it("the player's own kills, the clock and the leader's kills", () => {
    const h = hud(),
      s = fightScreen(h);
    s.strip(
      {
        scores: [
          { ...score(5), kills: 9 },
          { ...score(SEAT), kills: 4 },
        ],
        over: false,
        ticksLeft: 61 * TICK_RATE,
        killLimit: 30,
        heard: 1,
      },
      SEAT,
      false,
    );
    expect(h.strips.at(-1)).toMatchObject({ left: "You 4", mid: "1:01", right: "Top 9" });
  });
});

describe("the kill feed", () => {
  it("hands the HUD each new kill once, newest last, and takes it back when it is old", () => {
    const h = hud(),
      s = fightScreen(h),
      f = new FightView();
    let now = 1000;
    for (const v of [5, 6, 7]) {
      f.read(client([killEv(v, KILLER, 0)]), now, false);
      s.update(f, 0, now, () => {});
      now += 500;
    }
    s.update(f, 0, now, () => {});
    expect(h.lines.map((l) => l.victim.text)).toEqual(["p5", "p6", "p7"]);
    expect(h.box.children.length).toBe(3);
  });

  it("holds back the lines heard from a given moment on while asked, then hands them on in order", () => {
    const h = hud(),
      s = fightScreen(h),
      f = new FightView();
    f.read(client([killEv(5, KILLER, 0)]), 1000, false);
    f.read(client([killEv(6, KILLER, 0)]), 1500, false);
    f.read(client([killEv(7, KILLER, 0)]), 1600, false);
    s.update(f, 0, 1700, () => {}, false, 1500);
    expect(
      h.lines.map((l) => l.victim.text),
      "the kill and those after it wait",
    ).toEqual(["p5"]);
    s.update(f, 0, 2400, () => {});
    expect(h.lines.map((l) => l.victim.text)).toEqual(["p5", "p6", "p7"]);
  });
});

describe("a line leaving the kill feed", () => {
  const kills = (s: ReturnType<typeof fightScreen>, f: FightView, victims: number[], from: number) => {
    let now = from;
    for (const v of victims) {
      f.read(client([killEv(v, KILLER, 0)]), now, false);
      s.update(f, 0, now, () => {});
      now += 100;
    }
    return now;
  };
  const shown = (box: El) => box.children.filter((c): c is El => c instanceof El && !c.classes.has("out")).length;

  it("when old: fades and closes up over FEED_OUT_MS, stepped by update's clock, then is taken out", () => {
    const h = hud(),
      s = fightScreen(h),
      f = new FightView();
    kills(s, f, [5, 6], 1000);
    const old = h.box.children[0] as El;
    s.update(f, 0, 1000 + FEED_S * 1000 - 1, () => {});
    expect(
      [old.dips, old.dipKeys[0], old.dipOpts[0]!.duration, old.dipAt],
      "it fades in, then nothing moves while it stays",
    ).toEqual([1, [{ opacity: 0 }, { opacity: 1 }], FEED_IN_MS, [0, null]]);
    const left = 1000 + FEED_S * 1000;
    s.update(f, 0, left, () => {});
    expect(old.classes.has("out")).toBe(true);
    expect(old.dipOpts[1]!.duration).toBe(FEED_OUT_MS);
    expect(FEED_OUT_MS).toBeGreaterThanOrEqual(150);
    expect(FEED_OUT_MS).toBeLessThanOrEqual(200);
    expect(old.dipKeys[1]!.at(-1), "faded, risen a line, and the lines under it a whole line up").toEqual({
      opacity: 0,
      marginBottom: "-37px",
      transform: "translateY(-37px)",
    });
    s.update(f, 0, left + 90, () => {});
    expect(old.dipAt).toEqual([0, null, 0, 90]);
    expect(h.box.children.length, "still there, leaving").toBe(2);
    s.update(f, 0, left + FEED_OUT_MS, () => {});
    expect(h.box.children.length).toBe(1);
    s.update(f, 0, left + FEED_OUT_MS + 500, () => {});
    expect(old.dipAt, "its animation cancelled with it, and no writes once gone").toEqual([0, null, 0, 90, null]);
  });

  it("keeps to the line-count setting: lines past it leave with the same slide, and a new kill at the cap pushes the oldest out", () => {
    const h = hud(),
      s = fightScreen(h),
      f = new FightView();
    let now = kills(s, f, [5, 6, 7], 1000);
    f.feedLines = 2;
    s.update(f, 0, now, () => {});
    const first = h.box.children[0] as El;
    expect(first.classes.has("out")).toBe(true);
    expect(shown(h.box)).toBe(2);
    now = kills(s, f, [8], now + FEED_OUT_MS);
    expect(h.box.children.length, "the first gone, the second leaving").toBe(3);
    expect(shown(h.box)).toBe(2);
    expect((h.box.children[0] as El).classes.has("out")).toBe(true);
    f.feedLines = 0;
    s.update(f, 0, now, () => {});
    expect(shown(h.box), "none at 0").toBe(0);
    s.update(f, 0, now + FEED_OUT_MS, () => {});
    expect(h.box.children.length).toBe(0);
  });

  it("a new line fades in a frame at a time as the oldest starts to leave", () => {
    const h = hud(),
      s = fightScreen(h),
      f = new FightView();
    h.box.dataset.n = "2";
    const now = kills(s, f, [5, 6], 1000);
    f.read(client([killEv(7, KILLER, 0)]), now, false);
    for (let t = now; t <= now + FEED_IN_MS + 1; t += 1000 / 60) s.update(f, 0, t, () => {});
    const [old, , young] = h.box.children as El[];
    expect([old.classes.has("out"), old.dipAt[2], young.dipAt[0]], "both from the same frame").toEqual([true, 0, 0]);
    expect(young.dipAt[1]).toBeCloseTo(1000 / 60, 3);
    expect(young.dipAt.at(-1), "faded in, then left alone").toBeNull();
  });

  it("a line leaving for room is kept, run back from where it had got to, when the window grows back", () => {
    const h = hud(),
      s = fightScreen(h),
      f = new FightView();
    h.box.dataset.n = "2";
    let now = kills(s, f, [5, 6, 7], 1000) - 100;
    const old = h.box.children[0] as El;
    s.update(f, 0, (now += 60), () => {});
    expect(old.classes.has("out")).toBe(true);
    h.box.dataset.n = "3";
    s.update(f, 0, (now += 20), () => {});
    s.update(f, 0, (now += 30), () => {});
    expect([old.classes.has("out"), h.box.children.length, old.dipAt.slice(-2)]).toEqual([false, 3, [80, 50]]);
    s.update(f, 0, (now += FEED_OUT_MS), () => {});
    expect([old.dipAt.at(-1), h.box.children[0], h.lines.length]).toEqual([null, old, 3]);
  });

  it("a line sent out while fading in or running back leaves from where it is", () => {
    const h = hud(),
      s = fightScreen(h),
      f = new FightView();
    kills(s, f, [5], 1000);
    s.update(f, 0, 1000 + FEED_IN_MS / 2, () => {});
    f.feedLines = 0;
    s.update(f, 0, 1000 + FEED_IN_MS / 2, () => {});
    const fading = h.box.children[0] as El;
    expect(
      [fading.dipKeys[1]![0], fading.dipKeys[1]!.slice(1), fading.dipAt.at(-1)],
      "from half faded in, and the rest of the way as ever",
    ).toEqual([{ opacity: 0.5, marginBottom: "0px", transform: "none" }, (fading.dipKeys[1] ?? []).slice(1), 0]);
    expect(fading.dipKeys[1]!.at(-1)).toEqual({ opacity: 0, marginBottom: "-37px", transform: "translateY(-37px)" });
    // Out for room, run back 30 ms of the 80 it had gone, then out for room again: from 50 ms in, not from the start.
    const g = hud(),
      t = fightScreen(g),
      f2 = new FightView();
    g.box.dataset.n = "2";
    let now = kills(t, f2, [5, 6, 7], 1000) - 100;
    const old = g.box.children[0] as El;
    t.update(f2, 0, (now += 80), () => {});
    g.box.dataset.n = "3";
    t.update(f2, 0, now, () => {});
    t.update(f2, 0, (now += 30), () => {});
    expect([old.classes.has("out"), old.dipAt.at(-1)]).toEqual([false, 50]);
    g.box.dataset.n = "2";
    t.update(f2, 0, now, () => {});
    t.update(f2, 0, (now += 10), () => {});
    expect([old.classes.has("out"), old.dipAt.slice(-2), old.dipKeys.at(-1)![0]!.opacity]).toEqual([true, [50, 60], 1]);
    // Gone once it has risen; the names of the two that slid up are left as fitted.
    const fits = g.fitted.length;
    t.update(f2, 0, (now += FEED_OUT_MS), () => {});
    expect([g.box.children.length, g.fitted.length]).toEqual([2, fits]);
  });

  it("a line run back to where it had faded in to fades in the rest of the way, with no jump to full", () => {
    const h = hud(),
      s = fightScreen(h),
      f = new FightView();
    h.box.dataset.n = "1";
    for (const [v, at] of [
      [5, 1000 - FEED_IN_MS / 2],
      [6, 1000],
    ]) {
      f.read(client([killEv(v, KILLER, 0)]), at, false);
      s.update(f, 0, at, () => {});
    }
    const half = h.box.children[0] as El;
    expect([half.classes.has("out"), half.dipKeys[1]![0]!.opacity], "out for room, half faded in").toEqual([true, 0.5]);
    h.box.dataset.n = "2";
    s.update(f, 0, 1020, () => {});
    s.update(f, 0, 1040, () => {});
    expect([half.classes.has("out"), half.dipKeys.at(-1), half.dipAt.slice(-1)], "run back, then on from half").toEqual(
      [false, [{ opacity: 0 }, { opacity: 1 }], [FEED_IN_MS / 2]],
    );
    s.update(f, 0, 1050, () => {});
    expect(half.dipAt.at(-1)).toBe(FEED_IN_MS / 2 + 10);
  });

  it("a burst past the room: a line sent out the frame it was put up, never seen, is out at once and takes no room", () => {
    const h = hud(),
      s = fightScreen(h),
      f = new FightView();
    h.box.dataset.n = "3";
    f.read(client([5, 6, 7, 8, 9].map((v) => killEv(v, KILLER, 0))), 1000, false);
    s.update(f, 0, 1000, () => {});
    expect(h.lines.length).toBe(5);
    expect(
      [h.box.children.length, shown(h.box), h.box.children.map((c) => (c as El).dips)],
      "the three newest only, each just fading in",
    ).toEqual([3, 3, [1, 1, 1]]);
    // Still live, they come back in their places once the window has room, fading in.
    h.box.dataset.n = "5";
    s.update(f, 0, 1016, () => {});
    const order = h.box.children.map((c) => h.lines.findIndex((l) => (c as unknown as { line?: FeedLine }).line === l));
    expect([order, (h.box.children[0] as El).dipKeys.at(-1)]).toEqual([
      [0, 1, 2, 3, 4],
      [{ opacity: 0 }, { opacity: 1 }],
    ]);
  });

  it("keeps to the lines the window fits, oldest leaving first", () => {
    const h = hud(),
      s = fightScreen(h),
      f = new FightView();
    h.box.dataset.n = "3";
    kills(s, f, [5, 6, 7, 8], 1000);
    expect(h.lines.length).toBe(4);
    expect((h.box.children[0] as El).classes.has("out")).toBe(true);
    expect(shown(h.box)).toBe(3);
    // Hidden past the three while the window was short, it shows again to leave: fitted to the room it has then.
    expect(h.fitted.filter((d) => d === h.box.children[0])).toHaveLength(2);
  });

  it("a line gone for want of room comes back in its place once the window grows, while it is still live, and never before", () => {
    const h = hud(),
      s = fightScreen(h),
      f = new FightView();
    h.box.dataset.n = "3";
    let now = kills(s, f, [5, 6, 7, 8], 1000);
    for (const end = now + 500; now <= end; now += 16) s.update(f, 0, now, () => {});
    const order = () =>
      h.box.children.map((c) => h.lines.findIndex((l) => (c as unknown as { line?: FeedLine }).line === l));
    expect(order()).toEqual([1, 2, 3]);
    h.box.dataset.n = "4";
    s.update(f, 0, now, () => {});
    expect(
      [order(), h.lines.length, (h.box.children[0] as El).classes.has("out")],
      "the same line back on top, not handed over again",
    ).toEqual([[0, 1, 2, 3], 4, false]);
    const back = h.box.children[0] as El;
    expect([back.dipKeys.at(-1), back.dipAt.at(-1)], "it fades in as a new line does").toEqual([
      [{ opacity: 0 }, { opacity: 1 }],
      0,
    ]);
    s.update(f, 0, now + FEED_IN_MS / 2, () => {});
    expect(back.dipAt.at(-1)).toBe(FEED_IN_MS / 2);
    // Out for room again and past its time while out: gone for good, though the window then grows.
    h.box.dataset.n = "3";
    for (const end = 1000 + FEED_S * 1000 + FEED_OUT_MS; now <= end; now += 16) s.update(f, 0, now, () => {});
    h.box.dataset.n = "5";
    s.update(f, 0, now, () => {});
    expect([order().includes(0), h.lines.length]).toEqual([false, 4]);
  });

  it("a line gone for want of room is never put up again while the server still lists it: the rest keep time order", () => {
    const h = hud(),
      s = fightScreen(h),
      f = new FightView();
    h.box.dataset.n = "3";
    let now = kills(s, f, [5, 6, 7, 8], 1000);
    for (const end = now + 2000; now <= end; now += 16) s.update(f, 0, now, () => {});
    expect(h.lines.length, "each line handed over once").toBe(4);
    expect(h.box.children.length).toBe(3);
    expect(
      h.box.children.map((c) => h.lines.findIndex((l) => (c as unknown as { line?: FeedLine }).line === l)),
      "oldest first",
    ).toEqual([1, 2, 3]);
  });
});

describe("the kill feed through a death cam", () => {
  it("feed lines held for the death cam: each let go when the replay reaches the tick of its death, then shown its whole time", () => {
    const h = hud(),
      s = fightScreen(h),
      f = new FightView();
    const up = () => h.box.children.filter((c) => !(c as El).classes.has("out")).length,
      frame = (now: number, reached: number, held = true) =>
        s.update(f, 0, now, () => {}, false, held ? killedAt : Infinity, reached);
    const killedAt = 1000,
      K = 100;
    f.read(client([killEv(SEAT, KILLER, 0, false, K)]), killedAt, true);
    // Read 0.5 s later, a death 0.25 s after the player's.
    f.read(client([killEv(5, KILLER, 0, false, K + 16)]), killedAt + 500, true);
    frame(1600, -Infinity);
    expect(up(), "the replay short of the death").toBe(0);
    frame(3000, K + 6);
    expect(
      h.lines.map((l) => l.victim.text),
      "the own line at the death, the later kill not yet",
    ).toEqual(["p0"]);
    frame(3300, K + 15);
    expect(up()).toBe(1);
    frame(3500, K + 16);
    expect(h.lines.map((l) => l.victim.text)).toEqual(["p0", "p5"]);
    frame(4000, Infinity, false);
    frame(3000 + 6000 - 50, Infinity, false);
    expect(up(), "each its whole time from when it went up").toBe(2);
    frame(3000 + 6000 + 50, Infinity, false);
    expect(up()).toBe(1);
    frame(3500 + 6000 + 50, Infinity, false);
    expect(up()).toBe(0);
  });
});

describe("the fight screen's hit sound", () => {
  it("runs marked once for a frame of new Hits with the frame's best confirmation, and not for a new session's count", () => {
    const s = fightScreen(hud()),
      calls: unknown[][] = [],
      struck = (killed: boolean, zone: string) => ({ kind: "hit", killed, zone }) as unknown as MatchEvent;
    let f = new FightView(),
      now = 1000;
    const frame = (evs: MatchEvent[]) => {
      f.read(client(evs), now);
      s.update(f, 0, now, (...a) => {
        calls.push(a);
      });
      f.step(0.016);
      now += 16;
    };
    frame([]);
    frame([struck(false, "head")]);
    frame([struck(false, "chest")]);
    frame([struck(true, "chest"), struck(false, "head")]);
    expect(calls).toEqual([
      [false, "head"],
      [false, null],
      [true, "headKill"],
    ]);
    // A rejoin: a new session whose count has run on hears nothing for what it already holds.
    f = new FightView();
    f.marks = 7;
    frame([]);
    expect(calls.length).toBe(3);
  });
});

describe("the death that ends the match", () => {
  it("its replay is titled the final kill, unless another kill came after it", () => {
    const s = fightScreen(hud()),
      f = new FightView(),
      root = doc.body.children.filter((c): c is El => c instanceof El && c.className === "hf-fs").at(-1)!;
    const title = root.find("hf-kc").children[1] as El,
      over = { kind: "matchState", over: true, ticksLeft: 900, teams: null, killLimit: 30, scores: [] };
    let now = 1000;
    const frame = (evs: MatchEvent[], ended: boolean) => {
      f.read({ ...client(evs), matchState: ended ? over : null } as never, now, true);
      s.update(f, 0, now, () => {});
      now += 16;
    };
    frame([killEv(SEAT, KILLER, 0, false, 50)], false);
    s.killerCam(true);
    frame([], false);
    expect([f.finalKill, title.textContent]).toEqual([false, "Killcam"]);
    frame([], true);
    expect([f.finalKill, title.textContent]).toEqual([true, "Final kill"]);
    frame([killEv(5, 6, 1, false, 60)], true);
    expect([f.finalKill, title.textContent]).toEqual([false, "Killcam"]);
  });
  it("shows no red, card or grey once the summary has followed it", () => {
    const s = fightScreen(hud()),
      f = new FightView(),
      root = doc.body.children.filter((c): c is El => c instanceof El && c.className === "hf-fs").at(-1)!;
    const dim = root.find("hf-dim"),
      dead = root.find("hf-dead");
    f.read(client([killEv(SEAT, KILLER, 0)]), 1000, true);
    s.update(f, 0, 1000, () => {});
    expect([dim.style.display, dead.style.display, doc.body.classList.contains("hf-dying")]).toEqual([
      "block",
      "block",
      true,
    ]);
    for (const board of [false, true]) {
      s.update(f, 0, 1016, () => {}, board, Infinity, -Infinity, true);
      expect([dim.style.display, dead.style.display, doc.body.classList.contains("hf-dying"), s.deathLine()]).toEqual([
        "none",
        "none",
        false,
        null,
      ]);
    }
  });
});
