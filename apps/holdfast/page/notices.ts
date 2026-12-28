// The notices due to those whose code and fonts the page carries: for its credits, and for licenses.txt beside what the build finds itself.

import { readFileSync } from "node:fs";

const kept = (name: string) => readFileSync(new URL(`licences/${name}.txt`, import.meta.url), "utf8");
const of = (file: string) => readFileSync(new URL(`../../../node_modules/${file}`, import.meta.url), "utf8");
const [, permission] = /(Permission is hereby granted[\s\S]*)/.exec(of("three/LICENSE"))!;
const mit = (holder: string) => `Copyright (c) ${holder}\n\n${permission}`;
const sun = (year: number, at: string) =>
  `Copyright (C) ${year} by Sun Microsystems, Inc. All rights reserved.\n${at}\n` +
  "Permission to use, copy, modify, and distribute this\nsoftware is freely granted, provided that this notice\nis preserved.";

const NOTICES: [title: string, licence: string, text: string][] = [
  ["three.js", "MIT", of("three/LICENSE")],
  ["three-mesh-bvh", "MIT", of("three-mesh-bvh/LICENSE")],
  // A few lines of it go into every page that it builds.
  ["Vite", "MIT", /MIT License[\s\S]*?(?=\n# )/.exec(of("vite/LICENSE.md"))![0]],
  ["Geist", "SIL Open Font License 1.1", of("@fontsource-variable/geist/LICENSE")],
  // The rules' sines and powers, in rules/src and src/sim/fmath.ts.
  ["libm", "MIT", kept("libm")],
  ["musl libc", "MIT", mit("2005-2020 Rich Felker, et al.")],
  ["fdlibm", "Sun Microsystems notice", `${sun(1993, "\nDeveloped at SunSoft, a Sun Microsystems, Inc. business.")}\n\n${sun(2004, "")}`],
  // It came without a licence text, so this says what is known.
  ["Saltline", "shared as a public learning resource", `A shooter in one HTML file, shared as a public learning resource, free to reuse and adapt. The file names no author.

Taken from it: the shaders of the surfaces (src/render/saltline), and the container's builder with its corrugation,
sweep, noise and random numbers (src/play/codeYard.ts).`],
];

export const notices = NOTICES.map(([title, licence, text]) => ({
  id: `licence-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
  title,
  licence,
  text: text.trim(),
}));
