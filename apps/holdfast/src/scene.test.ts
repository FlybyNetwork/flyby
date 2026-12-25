import assert from "node:assert/strict";
import { test } from "node:test";
import { Scene, Vector3 } from "three";
import { Tracers } from "./scene.ts";

test("shots do not pile up on a page that is not drawn", () => {
  const scene = new Scene();
  const tracers = new Tracers(scene);
  for (let i = 0; i < 5000; i++) tracers.add(new Vector3(), new Vector3(i + 1, 1, 0), "#fff");
  assert.equal(scene.children.length, 40);
  tracers.fade(0.05);
  assert.equal(scene.children.length, 40);
  tracers.fade(0.05);
  assert.equal(scene.children.length, 0);
});
