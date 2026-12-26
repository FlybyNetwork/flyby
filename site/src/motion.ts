// Small pictures, which move only while they are seen.

const NS = "http://www.w3.org/2000/svg";

const cells = (box: Element | null, across: number, down: number, size: number, dress?: (cell: SVGElement, i: number) => void) => {
  if (!box) return;
  const [left, top] = [(240 - across * size + 4) / 2, (120 - down * size + 4) / 2];
  for (let i = 0; i < across * down; i++) {
    const cell = document.createElementNS(NS, "rect");
    const look = { x: left + (i % across) * size, y: top + Math.floor(i / across) * size, width: size - 4, height: size - 4, rx: 1, class: "cell" };
    for (const [name, value] of Object.entries(look)) cell.setAttribute(name, String(value));
    cell.style.setProperty("--i", String(i));
    dress?.(cell, i);
    box.append(cell);
  }
};
cells(document.querySelector(".timers g"), 24, 1, 8.6, (cell) => {
  cell.setAttribute("y", "36");
  cell.setAttribute("height", "48");
});
cells(document.querySelector(".random g"), 9, 5, 17, (cell, i) => i === 22 && cell.classList.add("won"));

const arts = new IntersectionObserver((entries) => entries.forEach((e) => e.target.classList.toggle("on", e.isIntersecting)));
for (const art of document.querySelectorAll(".art")) arts.observe(art);
