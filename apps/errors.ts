import assert from "node:assert/strict";
import { afterEach } from "node:test";

/** Imported by the test of a page, which then fails on what the page reports as an error: one that cannot draw itself only does that. */
const errors: unknown[] = [];
const { error } = console;
// Node's own warnings come this way too.
console.error = (...what) => (/^\(node:/.test(String(what[0])) ? error(...what) : void errors.push(...what));
afterEach(() => assert.deepEqual(errors.splice(0), []));
