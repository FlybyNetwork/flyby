import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dropHung, fetchAgain, Lost, onArrival } from "./download.ts";

const enc = (s: string) => new TextEncoder().encode(s);
/** A server that hands a body over a piece at a time, one each `every` ms; `hang` pieces in, it sends no more. */
function server(answers: { pieces: string[]; every: number; hang?: number; status?: number }[]) {
  const asked: string[] = [],
    cut: number[] = [];
  const net = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const at = asked.push(String(input)) - 1,
      a = answers[Math.min(at, answers.length - 1)];
    const lost = new Promise<never>((_, no) =>
      init!.signal!.addEventListener("abort", () => {
        cut.push(at);
        no(init!.signal!.reason);
      }),
    );
    lost.catch(() => {});
    if (a.hang === -1) return lost;
    let n = 0;
    return new Response(
      new ReadableStream({
        pull: async (to) => {
          if (n === a.hang) return lost;
          await new Promise((r) => setTimeout(r, a.every));
          if (n === a.pieces.length) to.close();
          else to.enqueue(enc(a.pieces[n++]));
        },
      }),
      { status: a.status ?? 200, headers: { "content-type": "application/wasm" } },
    );
  }) as typeof fetch;
  return { net, asked, cut };
}

describe("downloads", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("location", new URL("https://game.test/?play"));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    onArrival(() => {});
  });
  const whole = (p: Promise<Response>) =>
    p
      .then((r) => r.text())
      .then(
        (text) => ({ text }),
        (e: Error) => ({ failed: e.message }),
      );

  it("drops one that hangs, before its answer or part way in, and asks again", async () => {
    for (const hang of [-1, 1]) {
      const { net, asked, cut } = server([
        { pieces: ["ab", "cd"], every: 10, hang },
        { pieces: ["ab", "cd"], every: 10 },
      ]);
      const got = whole(fetchAgain(net)("/world/play.bin"));
      await vi.advanceTimersByTimeAsync(14_000);
      expect([asked.length, cut]).toEqual([1, []]);
      await vi.advanceTimersByTimeAsync(4000);
      expect(await got).toEqual({ text: "abcd" });
      expect([asked.length, cut]).toEqual([2, [0]]);
    }
  });
  it("fails after three tries that hang", async () => {
    const { net, asked } = server([{ pieces: [], every: 10, hang: 0 }]);
    const got = whole(fetchAgain(net)("/world/play.bin"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await got).toEqual({ failed: "nothing arrived for 15 s" });
    expect(asked).toHaveLength(3);
  });
  it("never drops a slow one, nor one that waits its turn behind others still arriving", async () => {
    const slow = server([{ pieces: Array(20).fill("x"), every: 10_000 }]),
      queued = server([{ pieces: ["late"], every: 100_000 }]);
    const a = whole(dropHung(slow.net)("/packs/a.hfp")),
      b = whole(fetchAgain(queued.net)("/sounds/b.ogg"));
    await vi.advanceTimersByTimeAsync(230_000);
    expect([await a, await b]).toEqual([{ text: "x".repeat(20) }, { text: "late" }]);
    expect([slow.asked.length, queued.asked.length]).toEqual([1, 1]);
  });
  it("tells of bytes as they arrive, and keeps the answer's status and type", async () => {
    let heard = 0;
    onArrival(() => heard++);
    const { net, asked } = server([{ pieces: ["a", "b", "c"], every: 10, status: 404 }]);
    const r = fetchAgain(net)("/x.wasm");
    await vi.advanceTimersByTimeAsync(100);
    expect([(await r).status, (await r).headers.get("content-type"), asked.length]).toEqual([
      404,
      "application/wasm",
      1,
    ]);
    expect(heard).toBe(4);
  });
  it("asks again while the server is busy or down, then fails with its status", async () => {
    for (const status of [408, 429, 500, 503]) {
      const { net, asked } = server([
        { pieces: ["busy"], every: 10, status },
        { pieces: ["ok"], every: 10 },
      ]);
      const got = whole(fetchAgain(net)("/world/play.bin"));
      await vi.advanceTimersByTimeAsync(2500);
      expect([await got, asked.length], `${status}`).toEqual([{ text: "ok" }, 2]);
    }
    const down = server([{ pieces: ["down"], every: 10, status: 503 }]);
    const got = fetchAgain(down.net)("/world/play.bin").catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(7000);
    expect(await got).toMatchObject({ message: "/world/play.bin: 503", status: 503 });
    expect(down.asked).toHaveLength(3);
  });
  it("gives a busy answer to a HEAD or a POST as it is, asked once", async () => {
    for (const method of ["HEAD", "POST"]) {
      const net = vi.fn(async () => new Response(null, { status: 503 }));
      expect([
        (await fetchAgain(net as unknown as typeof fetch)("/x", { method })).status,
        net.mock.calls.length,
      ]).toEqual([503, 1]);
    }
  });
  it("outlasts a connection gone for five seconds", async () => {
    let back = false;
    const net = (async () => {
      if (!back) throw new TypeError("Failed to fetch");
      return new Response("ok");
    }) as unknown as typeof fetch;
    const got = whole(fetchAgain(net)("/world/play.bin"));
    await vi.advanceTimersByTimeAsync(5000);
    back = true;
    await vi.advanceTimersByTimeAsync(3000);
    expect(await got).toEqual({ text: "ok" });
  });
  it("tells a download the connection lost from one the caller gave up", async () => {
    const net = (async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    const got = fetchAgain(net)("/x").catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(7000);
    expect(await got).toBeInstanceOf(Lost);
    const mine = new AbortController();
    mine.abort();
    expect(await fetchAgain(net)("/x", { signal: mine.signal }).catch((e: unknown) => e)).not.toBeInstanceOf(Lost);
  });
  it("leaves another site's addresses and anything sent to the caller", async () => {
    const net = vi.fn(async () => new Response("ok"));
    const f = fetchAgain(net as unknown as typeof fetch);
    await f("https://match.test/transport");
    await f("/__qa", { method: "POST" });
    expect(net.mock.calls).toEqual([
      ["https://match.test/transport", undefined],
      ["/__qa", { method: "POST" }],
    ]);
  });
  it("stops when the caller gives up", async () => {
    const { net, asked } = server([{ pieces: [], every: 10, hang: -1 }]),
      mine = new AbortController();
    const got = whole(fetchAgain(net)("/x", { signal: mine.signal }));
    mine.abort(new Error("mine"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect([await got, asked.length]).toEqual([{ failed: "mine" }, 1]);
  });
});
