import assert from "node:assert/strict";
import { test } from "node:test";
import { Way } from "./way.ts";

const took = (way: Way, ...all: number[]) => all.forEach((ms) => way.asked(0)(ms));

test("the way is the quickest of the last five requests, and said only beside a call that took longer", () => {
  const way = new Way();
  took(way, 480, 148.4);
  assert.equal(way.text(166), "", "two requests, and the first opened the line");
  took(way, 151);
  assert.equal(way.text(166), "The way to our server and back takes 148 ms.");
  assert.deepEqual([way.text(148.3), way.text(60), way.text(0)], ["", "", ""]);
  took(way, 90, 91, 92, 93);
  assert.equal(way.text(166), "The way to our server and back takes 90 ms.");
  took(way, 120, 120, 120, 120, 120);
  assert.equal(way.text(166), "The way to our server and back takes 120 ms.", "a slower network shows after five");
});

test("nothing from before a failure counts, nor a request that was out meanwhile", () => {
  const way = new Way();
  took(way, 40, 40, 40);
  const answered = way.asked(0);
  way.forget();
  assert.equal(way.text(166), "");
  answered(40);
  took(way, 148, 149);
  assert.equal(way.text(166), "");
  took(way, 150);
  assert.equal(way.text(166), "The way to our server and back takes 148 ms.");
});
