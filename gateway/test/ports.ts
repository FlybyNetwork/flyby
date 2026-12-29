import { createServer } from "node:net";

const isFree = (port: number) => new Promise<boolean>((done) => {
  const server = createServer().once("error", () => done(false));
  server.listen(port, "127.0.0.1", () => server.close(() => done(true)));
});

/** The first of `count` ports in a row that nobody has, below those that a computer gives out by itself. */
export async function freePorts(count: number) {
  for (;;) {
    const first = 20_000 + Math.floor(Math.random() * 10_000);
    if ((await Promise.all(Array.from({ length: count }, (_, i) => isFree(first + i)))).every(Boolean)) return first;
  }
}
