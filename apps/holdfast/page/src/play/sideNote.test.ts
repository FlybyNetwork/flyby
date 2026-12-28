import { describe, it, expect } from "vitest";
import { noteWords, type Told } from "./sideNote.ts";

describe("the line across the screen", () => {
  it("says the next match has started to a player who stayed for it", () => {
    expect(noteWords({ match: 3 }, { match: 4 })).toBe("The next match has started");
    // The page's first match is not a next one; nor is one it has been told of.
    expect(noteWords({ match: null }, { match: 4 })).toBe("");
    expect(noteWords({ match: 4 }, { match: 4 })).toBe("");
    expect(noteWords({ match: 4 }, { match: null })).toBe("");
  });
  it("says it to a player whose slow reload came back to a server made anew, which numbers its matches from 1 again", () => {
    const ended: Told = { match: 1, run: "7" };
    expect(noteWords(ended, { match: 1, run: "8" })).toBe("The next match has started");
    // Back in the break of the same match, or its number and run with nothing new.
    expect(noteWords(ended, { match: 1, run: "7", over: true })).toBe("");
    expect(noteWords(ended, { match: 1, run: "7" })).toBe("");
  });
  it("says once what a link back found, and nothing of the same one", () => {
    const was: Told = { match: 1 },
      died = { how: "died", match: 1 } as const;
    expect(noteWords(was, { match: 1, came: { how: "died", match: 1 } })).toBe("You died while you were away");
    expect(noteWords(was, { match: 1, came: { how: "new", match: 1 } })).toBe("This is a new match");
    expect(noteWords(was, { match: 1, came: { how: "newcomer", match: 1 } })).toBe(
      "You joined as a new player, with a new score",
    );
    expect(noteWords({ ...was, came: died }, { match: 1, came: died })).toBe("");
  });
});
