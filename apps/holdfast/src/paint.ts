// Every surface in the big top, painted here: no picture files.

import { CanvasTexture, RepeatWrapping, SRGBColorSpace } from "three";

export const INK = "#2b1a14";
export const CREAM = "#fff1cf";
export const RED = "#d8362a";
export const TEAL = "#1f7f7a";
export const GOLD = "#f0ad2d";
export const WOOD = "#c98d4f";

/** One colour for each seat. */
export const COLOURS = ["#e8452f", "#2f8fe0", "#f2b11f", "#3aa95a", "#9a57d6", "#ff7ab0", "#16b3b3", "#f47a1f"];

/** Always the same speckles. */
function chance(seed: number) {
  return () => (seed = (seed * 48271) % 2147483647) / 2147483647;
}

function painted(size: number, paint: (c: CanvasRenderingContext2D, size: number) => void) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  paint(canvas.getContext("2d")!, size);
  const texture = new CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

function wear(c: CanvasRenderingContext2D, size: number, seed: number, amount: number) {
  const roll = chance(seed);
  for (let i = 0; i < amount; i++) {
    c.fillStyle = roll() < 0.5 ? "rgba(43,26,20,.07)" : "rgba(255,241,207,.10)";
    const long = roll() * size * 0.09;
    c.fillRect(roll() * size, roll() * size, long, 1 + roll() * 3);
  }
}

function star(c: CanvasRenderingContext2D, x: number, y: number, r: number) {
  c.beginPath();
  for (let i = 0; i < 10; i++) {
    const [a, b] = [(i * Math.PI) / 5 - Math.PI / 2, i % 2 ? r * 0.42 : r];
    c.lineTo(x + Math.cos(a) * b, y + Math.sin(a) * b);
  }
  c.closePath();
  c.fill();
}

/** Two metres of planks. */
export const planks = () => painted(512, (c, s) => {
  const roll = chance(11);
  for (let i = 0; i < 8; i++) {
    c.fillStyle = `hsl(${28 + roll() * 6} ${46 + roll() * 10}% ${50 + roll() * 9}%)`;
    c.fillRect(0, (i * s) / 8, s, s / 8);
    c.fillStyle = "rgba(43,26,20,.45)";
    c.fillRect(0, (i * s) / 8, s, 3);
    c.fillRect(roll() * s, (i * s) / 8, 3, s / 8);
  }
  wear(c, s, 5, 260);
});

/** Two metres of upright stripes. */
export const stripes = (a: string, b: string) => painted(512, (c, s) => {
  for (let i = 0; i < 4; i++) {
    c.fillStyle = i % 2 ? a : b;
    c.fillRect((i * s) / 4, 0, s / 4, s);
  }
  wear(c, s, 7, 200);
});

/** The one side of a crate. */
export const crate = () => painted(256, (c, s) => {
  c.fillStyle = "#d8a05c";
  c.fillRect(0, 0, s, s);
  c.fillStyle = "rgba(43,26,20,.25)";
  for (let i = 1; i < 5; i++) c.fillRect(0, (i * s) / 5, s, 3);
  c.fillStyle = TEAL;
  c.fillRect(0, 0, s, 26);
  c.fillRect(0, s - 26, s, 26);
  c.fillRect(0, 0, 26, s);
  c.fillRect(s - 26, 0, 26, s);
  c.fillStyle = GOLD;
  star(c, s / 2, s / 2, s * 0.24);
  wear(c, s, 3, 140);
});

/** Three metres of painted board, with a target in the middle. */
export const board = () => painted(512, (c, s) => {
  c.fillStyle = TEAL;
  c.fillRect(0, 0, s, s);
  c.fillStyle = CREAM;
  c.fillRect(0, 0, s, 30);
  c.fillRect(0, s - 54, s, 54);
  c.fillStyle = GOLD;
  for (let i = 0; i < 8; i++) {
    c.beginPath();
    c.arc(((i + 0.5) * s) / 8, 30, s / 16, 0, Math.PI);
    c.fill();
  }
  [RED, CREAM, RED, CREAM, RED].forEach((colour, i) => {
    c.fillStyle = colour;
    c.beginPath();
    c.arc(s / 2, s * 0.5, s * (0.27 - i * 0.055), 0, 7);
    c.fill();
  });
  wear(c, s, 9, 320);
});

/** The whole floor: sawdust, and a ring for each step to the middle. */
export const sawdust = () => painted(2048, (c, s) => {
  c.fillStyle = "#e4bd80";
  c.fillRect(0, 0, s, s);
  const roll = chance(23);
  for (const [r, colour] of [[0.47, RED], [0.455, "#e4bd80"], [0.33, CREAM], [0.318, "#e4bd80"]] as const) {
    c.fillStyle = colour;
    c.beginPath();
    c.arc(s / 2, s / 2, s * r, 0, 7);
    c.fill();
  }
  for (let i = 0; i < 26000; i++) {
    c.fillStyle = `hsla(${28 + roll() * 14} 55% ${38 + roll() * 45}% / .35)`;
    c.fillRect(roll() * s, roll() * s, 1 + roll() * 5, 1 + roll() * 2);
  }
});
