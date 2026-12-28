import { describe, expect, it } from "vitest";
import { MatchCues, confirmOf, cueOf, uiSounds, type UiCue } from "./cues.ts";

describe("hit confirmation", () => {
  it("adds nothing to a plain hit, a ring to a head, a chime to a kill, both to a kill by the head", () => {
    expect(confirmOf(false, false)).toBeNull();
    expect(confirmOf(false, true)).toBe("head");
    expect(confirmOf(true, false)).toBe("kill");
    expect(confirmOf(true, true)).toBe("headKill");
  });
});

describe("a match starting and ending", () => {
  it("knows whether the match in play, or just ended, was seen starting, not joined part-way", () => {
    const m = new MatchCues();
    m.step(true, false);
    expect(m.sawStart).toBe(false);
    m.step(true, true);
    expect(m.sawStart).toBe(false);
    m.step(true, false);
    expect(m.sawStart).toBe(true);
    m.step(true, true);
    expect(m.sawStart).toBe(true);
    m.step(false, false);
    m.step(true, false);
    expect(m.sawStart).toBe(false);
  });
  it("starts once when play begins outside the break, ends once when the break follows, and says nothing when the link goes", () => {
    const m = new MatchCues();
    expect(m.step(false, false)).toBeNull();
    expect(m.step(true, true)).toBeNull();
    expect(m.step(true, false)).toBe("start");
    expect(m.step(true, false)).toBeNull();
    expect(m.step(true, true)).toBe("end");
    expect(m.step(true, true)).toBeNull();
    expect(m.step(true, false)).toBe("start");
    expect(m.step(false, false)).toBeNull();
  });
});

// Enough of an element for closest(): a button (with a role, a cue or disabled), a slider, or text inside a button.
const el = (tag: string, attrs: Record<string, string> = {}, parent: unknown = null, disabled = false) => {
  const e = {
    tag,
    attrs,
    disabled,
    parent,
    getAttribute: (k: string) => attrs[k] ?? null,
    closest(sel: string): unknown {
      const hit =
        sel === "button"
          ? tag === "button"
          : sel === "input[type=range]"
            ? tag === "input" && attrs.type === "range"
            : false;
      return hit ? e : ((parent as { closest(s: string): unknown } | null)?.closest(sel) ?? null);
    },
  };
  return e as unknown as Element;
};

describe("interface sounds from the page", () => {
  it("names a hover, a click, a tab and a slider step, and nothing for a disabled button or plain text", () => {
    const b = el("button"),
      inner = el("span", {}, b);
    expect(cueOf("pointerover", inner)).toBe("hover");
    expect(cueOf("click", b)).toBe("click");
    expect(cueOf("click", el("button", { role: "tab" }))).toBe("tab");
    expect(cueOf("input", el("input", { type: "range" }))).toBe("step");
    expect(cueOf("input", el("input", { type: "text" }))).toBeNull();
    expect(cueOf("click", el("button", {}, null, true))).toBeNull();
    expect(cueOf("click", el("div"))).toBeNull();
  });

  it("plays each event's cue once, and a hover once per button entered", () => {
    const handlers = new Map<string, (e: Event) => void>(),
      played: UiCue[] = [];
    uiSounds({ addEventListener: (t: string, f: unknown) => handlers.set(t, f as (e: Event) => void) }, (c) =>
      played.push(c),
    );
    const fire = (type: string, target: Element) => handlers.get(type)!({ target } as unknown as Event);
    const a = el("button"),
      b = el("button"),
      text = el("span", {}, a),
      page = el("div");
    fire("pointerover", a);
    fire("pointerover", text);
    fire("pointerover", a);
    fire("pointerover", b);
    fire("pointerover", page);
    fire("pointerover", b);
    fire("click", a);
    fire("input", el("input", { type: "range" }));
    expect(played).toEqual(["hover", "hover", "hover", "click", "step"]);
  });
});

describe("a match joined or the link lost", () => {
  it("says nothing for a match already under way at joining, or on coming back after the link went", () => {
    const m = new MatchCues();
    expect(m.step(true, false)).toBeNull();
    expect(m.step(true, true)).toBe("end");
    expect(m.step(true, false)).toBe("start");
    expect(m.step(false, false)).toBeNull();
    expect(m.step(true, false)).toBeNull();
  });
});
