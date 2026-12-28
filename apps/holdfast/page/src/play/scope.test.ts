import { expect, it } from "vitest";
import { tagOver } from "./scope.ts";

it("a tag stands the gap over the head", () => {
  expect(tagOver({ x: 900, y: 500 }, 10)).toEqual({ x: 900, y: 490 });
});
