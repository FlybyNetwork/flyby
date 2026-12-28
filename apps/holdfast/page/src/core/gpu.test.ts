import { readFileSync } from "node:fs";
import { sourceText } from "../sourceText.ts";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  benchTier,
  BUDGET_MS,
  fellToWebGL,
  gpuReport,
  RETRY_MS,
  startGpu,
  tellLost,
  HIGH_COST,
  HIGH_UNDER_MS,
  LOW_FROM_MS,
  noGpuLine,
  noGpuScreen,
  nextFrame,
  noWebGpuWords,
  pageShown,
  startDevice,
  timeFrames,
  type GpuReport,
  type NoGpu,
} from "./gpu.ts";
import { browserOf } from "./setup.ts";

const card = (r: Partial<GpuReport>): GpuReport => ({
  name: "test card",
  vendor: "",
  architecture: "",
  fallback: false,
  ...r,
});
const device = (lost: GPUDeviceLostInfo | null = null) => ({
  lost: lost ? Promise.resolve(lost) : new Promise(() => {}),
  destroy() {},
});
const adapter = (info: Partial<GPUAdapterInfo>, extra = {}) =>
  ({
    info,
    limits: {},
    features: new Set<string>(),
    requestDevice: async () => device(),
    ...extra,
  }) as unknown as GPUAdapter;

describe("the graphics card the browser gives", () => {
  const no = async (gpu: GPU | undefined, secure = true) => {
    const r = await gpuReport(gpu, secure, async () => {});
    return "why" in r ? noGpuLine(r) : null;
  };

  it("logs navigator.gpu missing, with a page that is not secure as its own reason", async () => {
    expect(await no(undefined)).toBe(
      "failed to start: no WebGPU (missing: navigator.gpu missing: this browser has no WebGPU)",
    );
    expect(await no(undefined, false)).toBe(
      "failed to start: no WebGPU (insecure: navigator.gpu missing: not a secure page)",
    );
  });

  const now = async () => {};
  const asking = (
    answers: ((o: GPURequestAdapterOptions) => GPUAdapter | null)[],
    asked: GPURequestAdapterOptions[] = [],
  ) =>
    ({
      requestAdapter: async (o: GPURequestAdapterOptions) => {
        asked.push(o);
        const f = answers[Math.min(asked.length, answers.length) - 1];
        return f(o);
      },
    }) as unknown as GPU;
  const level = (o: GPURequestAdapterOptions) => (o as { featureLevel?: string }).featureLevel;

  it("logs a null adapter, and a compatibility adapter as its own reason with its info, never started on", async () => {
    const asked: GPURequestAdapterOptions[] = [];
    const gpu = (compat: boolean) =>
      asking(
        [(o) => (compat && level(o) === "compatibility" ? adapter({ vendor: "Intel", architecture: "gen-9" }) : null)],
        asked,
      );
    const tried = "requestAdapter: high-performance null, again after 1000 ms null, default power null";
    expect(await no(gpu(false))).toBe(
      `failed to start: no WebGPU (no-adapter: ${tried}; no compatibility adapter; no fallback adapter)`,
    );
    expect(await no(gpu(true))).toBe(
      `failed to start: no WebGPU (compat-only: ${tried}; compatibility adapter intel gen-9; no fallback adapter)`,
    );
    expect(asked.slice(0, 5)).toEqual([
      { powerPreference: "high-performance" },
      { powerPreference: "high-performance" },
      {},
      { featureLevel: "compatibility" },
      { forceFallbackAdapter: true },
    ]);
  });

  it("logs the message requestAdapter threw, each time it was asked", async () => {
    expect(
      await no({
        requestAdapter: async () => {
          throw new DOMException("blocked by policy", "NotAllowedError");
        },
      } as unknown as GPU),
    ).toBe(
      "failed to start: no WebGPU (adapter-threw: requestAdapter: high-performance threw NotAllowedError: blocked by policy, again after 1000 ms threw NotAllowedError: blocked by policy, default power threw NotAllowedError: blocked by policy; no compatibility adapter; no fallback adapter)",
    );
  });

  it("asks again after a wait when the first ask gives null, as a browser just restarted can", async () => {
    const waited: number[] = [],
      card = adapter({ vendor: "NVIDIA", architecture: "turing" });
    const r = await gpuReport(asking([() => null, () => card]), true, async (ms) => {
      waited.push(ms);
    });
    expect(r).toMatchObject({
      adapter: card,
      asked: "requestAdapter: high-performance null, then adapter nvidia turing",
    });
    expect(waited).toEqual([RETRY_MS]);
  });

  it("asks again when the first ask throws, and does not take the throw for no WebGPU", async () => {
    let n = 0;
    const card = adapter({ vendor: "AMD" });
    const r = await gpuReport(
      {
        requestAdapter: async () => {
          if (n++ === 0) throw new DOMException("GPU process gone", "OperationError");
          return card;
        },
      } as unknown as GPU,
      true,
      now,
    );
    expect(r).toMatchObject({ adapter: card });
  });

  it("takes the default-power card when high performance gives none", async () => {
    const card = adapter({ vendor: "Intel", architecture: "xe" });
    const r = await gpuReport(asking([(o) => (o.powerPreference ? null : card)]), true, now);
    expect(r).toMatchObject({
      adapter: card,
      name: "intel xe",
      asked: "requestAdapter: high-performance null, again after 1000 ms null, then adapter intel xe",
    });
  });

  it("names a software adapter the browser would give only when forced, and does not run on it", async () => {
    const soft = adapter({ vendor: "Google", architecture: "swiftshader", isFallbackAdapter: true });
    expect(await no(asking([(o) => (o.forceFallbackAdapter ? soft : null)]))).toMatch(
      /^failed to start: no WebGPU \(no-adapter: .*; no compatibility adapter; fallback adapter google swiftshader \(fallback\)\)$/,
    );
  });

  it("makes no device: a card that is there costs the boot no probe", async () => {
    let made = 0;
    const a = adapter(
      {},
      {
        requestDevice: async () => {
          made++;
          return device();
        },
      },
    );
    expect(await gpuReport({ requestAdapter: async () => a } as unknown as GPU)).not.toHaveProperty("why");
    expect(made).toBe(0);
  });
});

describe("the device the game draws on", () => {
  const nvidia = { vendor: "NVIDIA", architecture: "turing", device: "0x1f08", description: "RTX 2060" };
  const line = (r: Awaited<ReturnType<typeof startDevice>>) => ("why" in r ? noGpuLine(r) : null);

  it("is made on the adapter the check reported on, and is the device that adapter made", async () => {
    let asked = 0;
    const made = device(),
      a = adapter(nvidia, { requestDevice: async () => made });
    const card = await gpuReport({
      requestAdapter: async () => {
        asked++;
        return a;
      },
    } as unknown as GPU);
    if ("why" in card) throw new Error("no card");
    expect(card).toMatchObject({ name: "nvidia turing 0x1f08 RTX 2060", adapter: a });
    const started = await startDevice(card.adapter);
    expect(started).toMatchObject({ device: made });
    expect(asked).toBe(1);
  });

  it("names a device lost after it started as lost, not as failing to start, at the next read", async () => {
    let lose: (l: Partial<GPUDeviceLostInfo>) => void = () => {};
    const r = await startDevice(
      adapter(nvidia, {
        requestDevice: async () => ({
          lost: new Promise((done) => {
            lose = done;
          }),
          destroy() {},
        }),
      }),
    );
    if ("why" in r) throw new Error("the device was refused");
    await new Promise((done) => setTimeout(done, 5));
    expect(r.lost()).toBeNull();
    r.running();
    lose({ reason: "unknown", message: "D3D12 device removed" });
    await Promise.resolve();
    expect(r.lost() && noGpuLine(r.lost()!)).toBe(
      "failed to start: no WebGPU (device-lost: device with 0 features lost (unknown) D3D12 device removed; adapter nvidia turing 0x1f08 RTX 2060)",
    );
  });

  it("asks for only the features the card offers and no limits, so no ask of the game can block a card that has WebGPU", async () => {
    let asked: GPUDeviceDescriptor | undefined;
    const a = adapter(nvidia, {
      features: new Set(["timestamp-query", "shader-f16"]),
      requestDevice: async (d: GPUDeviceDescriptor) => {
        asked = d;
        return device();
      },
    });
    expect(await startDevice(a)).toHaveProperty("device");
    expect(asked).toEqual({ requiredFeatures: ["timestamp-query", "shader-f16"] });
  });

  it("names the error requestDevice threw, with the card", async () => {
    const a = adapter(nvidia, {
      requestDevice: async () => {
        throw new DOMException("D3D12 device creation failed", "OperationError");
      },
    });
    expect(line(await startDevice(a))).toBe(
      "failed to start: no WebGPU (device-failed: requestDevice with 0 features threw OperationError: D3D12 device creation failed; adapter nvidia turing 0x1f08 RTX 2060)",
    );
  });

  it("names a device lost while the renderer started, and not one destroyed by the page", async () => {
    const later = (info: Partial<GPUDeviceLostInfo>) => {
      let lose = () => {};
      const a = adapter(nvidia, {
        requestDevice: async () => ({
          lost: new Promise((done) => {
            lose = () => done(info);
          }),
          destroy() {},
        }),
      });
      return { a, lose: () => lose() };
    };
    const one = later({ reason: "unknown", message: "GPU process crashed" }),
      two = later({ reason: "destroyed", message: "" });
    const lost = await startDevice(one.a),
      gone = await startDevice(two.a);
    if ("why" in lost || "why" in gone) throw new Error("the device was refused");
    one.lose();
    two.lose();
    await Promise.resolve();
    expect(lost.lost() && noGpuLine(lost.lost()!)).toBe(
      "failed to start: no WebGPU (device-failed: device with 0 features lost (unknown) GPU process crashed; adapter nvidia turing 0x1f08 RTX 2060)",
    );
    expect(gone.lost()).toBeNull();
  });
  it("names a device destroyed under a running game as lost, as its picture is frozen all the same", async () => {
    let lose = () => {};
    const s = await startDevice(
      adapter(nvidia, {
        requestDevice: async () => ({
          lost: new Promise((done) => {
            lose = () => done({ reason: "destroyed", message: "" });
          }),
          destroy() {},
        }),
      }),
    );
    if ("why" in s) throw new Error("the device was refused");
    s.running();
    lose();
    await Promise.resolve();
    expect(s.lost()?.why).toBe("device-lost");
  });
  it("offers a reload where the graphics fail, but none where the page was not opened securely", () => {
    const src = sourceText(new URL("../game.ts", import.meta.url)),
      body = src.slice(src.indexOf("function noWebGPU("));
    expect(body).toMatch(/no\.why === "insecure" \? null : reloadButton\(/);
  });

  it("refuses a device that comes back already lost, where the browser could not make it", async () => {
    const a = adapter(nvidia, {
      requestDevice: async () => ({
        lost: Promise.resolve({ reason: "unknown", message: "adapter expired" }),
        destroy() {},
      }),
    });
    expect(line(await startDevice(a))).toBe(
      "failed to start: no WebGPU (device-failed: device with 0 features lost (unknown) adapter expired; adapter nvidia turing 0x1f08 RTX 2060)",
    );
  });

  describe("started from the browser", () => {
    const now = async () => {};
    // Each ask for an adapter gives a fresh one whose device is made by `make`, told which ask and which features.
    const browser = (make: (n: number, d: GPUDeviceDescriptor) => unknown) => {
      let n = 0;
      return {
        requestAdapter: async () => {
          const k = n++;
          return adapter(nvidia, {
            features: new Set(["shader-f16"]),
            requestDevice: async (d: GPUDeviceDescriptor) => make(k, d),
          });
        },
      } as unknown as GPU;
    };

    it("asks a fresh adapter for a device with no optional features when the card refuses one it listed", async () => {
      const asked: GPUDeviceDescriptor[] = [];
      const r = await startGpu(
        browser((_, d) => {
          asked.push(d);
          if (d.requiredFeatures?.length) throw new TypeError("shader-f16 is not supported");
          return device();
        }),
        true,
        now,
      );
      expect(r).toMatchObject({
        card: { name: "nvidia turing 0x1f08 RTX 2060" },
        bare: true,
        asked:
          "requestDevice with 1 features threw TypeError: shader-f16 is not supported; adapter nvidia turing 0x1f08 RTX 2060",
      });
      expect(asked.map((d) => d.requiredFeatures)).toEqual([["shader-f16"], []]);
    });

    it("asks again on a fresh adapter, with every feature, when the first device comes back lost", async () => {
      const asked: GPUDeviceDescriptor[] = [];
      const r = await startGpu(
        browser((n, d) => {
          asked.push(d);
          return n === 0 ? device({ reason: "unknown", message: "adapter expired" } as GPUDeviceLostInfo) : device();
        }),
        true,
        now,
      );
      expect(r).toHaveProperty("started.device");
      expect(r).toMatchObject({
        asked: expect.stringMatching(/^device with 1 features lost \(unknown\) adapter expired/),
      });
      expect(asked.map((d) => d.requiredFeatures)).toEqual([["shader-f16"], ["shader-f16"]]);
    });

    it("asks again with every feature when requestDevice threw on a card that lists none, as there was none to drop", async () => {
      const a = () =>
        adapter(nvidia, {
          features: undefined,
          requestDevice: async () => {
            throw new DOMException("D3D12 device creation failed", "OperationError");
          },
        });
      const r = await startGpu({ requestAdapter: async () => a() } as unknown as GPU, true, now);
      expect("why" in r && r.detail).toBe(
        "requestDevice with 0 features threw OperationError: D3D12 device creation failed; adapter nvidia turing 0x1f08 RTX 2060; then requestDevice with 0 features threw OperationError: D3D12 device creation failed; adapter nvidia turing 0x1f08 RTX 2060",
      );
    });

    it("logs every round's adapter answers and device answers, whether the second round starts or fails", async () => {
      // Each round's first ask for an adapter gives null; the first device asked for throws.
      const run = (second: () => unknown) => {
        let k = 0,
          made = 0;
        const gpu = {
          requestAdapter: async () =>
            k++ % 2 === 0
              ? null
              : adapter(nvidia, {
                  features: new Set(["shader-f16"]),
                  requestDevice: async () => {
                    if (made++ === 0) throw new TypeError("shader-f16 is not supported");
                    return second();
                  },
                }),
        } as unknown as GPU;
        return startGpu(gpu, true, now);
      };
      const round = "requestAdapter: high-performance null, then adapter nvidia turing 0x1f08 RTX 2060",
        refused =
          "requestDevice with 1 features threw TypeError: shader-f16 is not supported; adapter nvidia turing 0x1f08 RTX 2060";
      const ok = await run(() => device());
      expect(ok).toMatchObject({ asked: `${round}; then ${refused}; then ${round}` });
      const failed = await run(() => {
        throw new DOMException("D3D12 device creation failed", "OperationError");
      });
      expect("why" in failed && noGpuLine(failed)).toBe(
        `failed to start: no WebGPU (device-failed: ${round}; then ${refused}; then ${round}; then requestDevice with no features threw OperationError: D3D12 device creation failed; adapter nvidia turing 0x1f08 RTX 2060)`,
      );
    });

    it("keeps the first round's answers when the second finds no card", async () => {
      let k = 0;
      const gpu = {
        requestAdapter: async () =>
          k++ === 1
            ? adapter(nvidia, {
                requestDevice: async () => {
                  throw new TypeError("no");
                },
              })
            : null,
      } as unknown as GPU;
      const r = await startGpu(gpu, true, now);
      expect("why" in r && r.why).toBe("device-failed");
      expect("why" in r && r.detail).toMatch(
        /^requestAdapter: high-performance null, then adapter nvidia .*; then requestDevice with 0 features threw TypeError: no; .*; then requestAdapter: high-performance null, again after 1000 ms null, default power null; /,
      );
    });

    it("shows the page only once both asks fail, and logs both with the card", async () => {
      const r = await startGpu(
        browser(() => {
          throw new DOMException("D3D12 device creation failed", "OperationError");
        }),
        true,
        now,
      );
      expect("why" in r && noGpuLine(r)).toBe(
        "failed to start: no WebGPU (device-failed: requestDevice with 1 features threw OperationError: D3D12 device creation failed; adapter nvidia turing 0x1f08 RTX 2060; then requestDevice with no features threw OperationError: D3D12 device creation failed; adapter nvidia turing 0x1f08 RTX 2060)",
      );
    });

    it("starts at once on a card that answers, with nothing retried", async () => {
      expect(
        await startGpu(
          browser(() => device()),
          true,
          now,
        ),
      ).toMatchObject({ asked: null, bare: false });
    });
  });

  it("is still working while its lost promise waits", async () => {
    const r = await startDevice(adapter(nvidia));
    if ("why" in r) throw new Error("the device was refused");
    await Promise.resolve();
    expect(r.lost()).toBeNull();
  });
});

describe("a renderer that fell back to WebGL", () => {
  it("is a failed start with its reason and card, never a game drawn on WebGL", () => {
    const r = fellToWebGL(false, card({ name: "intel xe" }));
    expect(r && noGpuLine(r)).toBe("failed to start: no WebGPU (webgl: renderer fell back to WebGL; adapter intel xe)");
    expect(fellToWebGL(true, card({}))).toBeNull();
  });

  it("is read in the boot right after the device is checked for loss, before anything is drawn, and its exit destroys the device", () => {
    const src = sourceText(new URL("../game.ts", import.meta.url)),
      create = src.indexOf("await Engine.create(");
    const lost = src.indexOf("const lost = started.lost(); if (lost) return noWebGPU(door, lost);");
    const read = src.indexOf(
      "const webgl = fellToWebGL(engine.isWebGPU, gpu); if (webgl) { started.device.destroy(); return noWebGPU(door, webgl); }",
    );
    expect(create).toBeGreaterThan(0);
    expect(lost).toBeGreaterThan(create);
    expect(read).toBeGreaterThan(lost);
    expect(src.slice(create, read).split(";")).toHaveLength(4);
  });
});

describe("the page shown in place of the game", () => {
  const each: NoGpu["why"][] = [
    "missing",
    "insecure",
    "no-adapter",
    "compat-only",
    "adapter-threw",
    "device-failed",
    "device-lost",
    "webgl",
  ];
  const UA = {
    chrome: browserOf("", {
      brands: [
        { brand: "Chromium", version: "131" },
        { brand: "Google Chrome", version: "131" },
      ],
      platform: "Windows",
    }),
    edge: browserOf(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
    ),
    firefox: browserOf("Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0"),
    safari: browserOf(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15",
    ),
    other: browserOf("SomeBrowser/1.0"),
    iosSafari: browserOf(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
    ),
    iosEdge: browserOf(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 EdgiOS/131.0.2903.0 Mobile/15E148 Safari/605.1.15",
    ),
    iosChrome: browserOf(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1",
    ),
  };

  it("says, for each reason, what happened and what the player can do, and carries the reason for a screenshot", () => {
    for (const why of each) {
      const s = noGpuScreen({ why, detail: "what the browser said" }, UA.chrome);
      expect(s).toEqual({ ...noWebGpuWords(why, UA.chrome), code: `Details: ${why}: what the browser said` });
      expect(s.title.length * s.step.length).toBeGreaterThan(0);
      for (const b of Object.values(UA)) {
        const w = noWebGpuWords(why, b);
        expect(`${w.title} ${w.step}`, why).not.toMatch(/webgpu|adapter|navigator|device-/i);
      }
    }
  });

  it("tells a Chrome player with no adapter that Chrome blocked the card or acceleration is off, and where to see it", () => {
    const w = noWebGpuWords("no-adapter", UA.chrome);
    expect(w.step).toMatch(/chrome:\/\/gpu/);
    expect(w.step).toMatch(/hardware acceleration/i);
    expect(w.title).toMatch(/^Chrome is not letting the game use/);
    // One cause is not named, so nothing sends the player to look for which.
    expect(w.step).toMatch(/to see why/);
    // A current Firefox on Linux is refused here too: age is not the fault.
    expect(noWebGpuWords("missing", UA.firefox).title).not.toMatch(/too old/);
    expect(noWebGpuWords("no-adapter", UA.edge).step).toMatch(/edge:\/\/gpu/);
  });

  it("names the player's own browser, never Chrome to a Firefox or Safari player, and no browser where it cannot be told", () => {
    for (const why of each) {
      for (const [b, own] of [
        [UA.firefox, /Firefox/],
        [UA.safari, /Safari|macOS/],
      ] as const) {
        const w = noWebGpuWords(why, b);
        expect(`${w.title} ${w.step}`).not.toMatch(/chrome:\/\/|Chrome has|Update Chrome|Chrome or Edge \(/);
        if (why === "no-adapter" || why === "missing") expect(`${w.title} ${w.step}`).toMatch(own);
      }
      const n = noWebGpuWords(why, UA.other);
      expect(`${n.title} ${n.step}`).not.toMatch(/chrome:\/\/|Firefox|Safari|Chrome has|Update Chrome/);
    }
    expect(noWebGpuWords("no-adapter", UA.firefox).step).toMatch(/about:support/);
    expect(noWebGpuWords("device-failed", UA.safari).step).not.toMatch(/:\/\//);
  });

  it("tells a Safari or iOS player to update the system, never to turn on acceleration or update a graphics driver, an iPad included", () => {
    const ipad = browserOf(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15",
      null,
      5,
    );
    for (const b of [UA.safari, UA.iosSafari, UA.iosEdge, ipad]) {
      for (const why of ["no-adapter", "device-failed", "webgl"] as const)
        expect(noWebGpuWords(why, b).step).not.toMatch(/acceleration|driver/i);
    }
    expect(noWebGpuWords("no-adapter", ipad).step).toMatch(/iOS/);
    expect(noWebGpuWords("device-failed", UA.safari).step).toMatch(/macOS/);
    expect(noWebGpuWords("webgl", UA.safari).step).toMatch(/macOS/);
    expect(noWebGpuWords("webgl", UA.iosSafari).step).toMatch(/iOS/);
  });

  it("does not send a player whose browser has no WebGPU at all to the acceleration setting, which does not bring it back", () => {
    for (const b of Object.values(UA)) expect(noWebGpuWords("missing", b).step).not.toMatch(/acceleration/i);
    expect(noWebGpuWords("missing", UA.chrome).step).toMatch(/update/i);
  });

  it("tells a player on iOS, whichever browser, to update iOS, never macOS or Chrome", () => {
    for (const b of [UA.iosSafari, UA.iosEdge, UA.iosChrome]) {
      const { step } = noWebGpuWords("missing", b);
      expect(step).toMatch(/Update iOS/);
      expect(step).not.toMatch(/macOS|Chrome/);
    }
  });

  it("tells a player whose card stopped after the game started to reload, not to update a driver that started it", () => {
    for (const b of Object.values(UA)) {
      const w = noWebGpuWords("device-lost", b);
      expect(w.title).toMatch(/stopped responding/);
      expect(w.step).toMatch(/^Reload to start it again/);
      expect(`${w.title} ${w.step}`).not.toMatch(/driver|would not start/);
    }
  });

  it("gives every reason its own title", () => {
    expect(new Set(each.map((w) => noWebGpuWords(w, UA.chrome).title)).size).toBe(each.length);
  });
});

describe("the card reported", () => {
  it("reports the name, vendor, architecture and software flag, asking for the card the renderer asks for", async () => {
    let asked: GPURequestAdapterOptions | undefined;
    const gpu = {
      requestAdapter: async (o?: GPURequestAdapterOptions) => {
        asked = o;
        return adapter({
          vendor: "NVIDIA",
          architecture: "ampere",
          device: "0x2204",
          description: "RTX 3090",
          isFallbackAdapter: false,
        });
      },
    } as unknown as GPU;
    expect(await gpuReport(gpu)).toEqual({
      name: "nvidia ampere 0x2204 RTX 3090",
      vendor: "nvidia",
      architecture: "ampere",
      fallback: false,
      adapter: expect.anything(),
    });
    expect(asked).toEqual({ powerPreference: "high-performance" });
  });

  it("reads a browser without adapter info as an unknown card, and takes the software flag from the adapter where info lacks it", async () => {
    expect(
      await gpuReport({
        requestAdapter: async () => ({ limits: {}, requestDevice: async () => device() }),
      } as unknown as GPU),
    ).toEqual({ name: "", vendor: "", architecture: "", fallback: false, adapter: expect.anything() });
    expect(
      await gpuReport({
        requestAdapter: async () => adapter({ vendor: "google" }, { isFallbackAdapter: true }),
      } as unknown as GPU),
    ).toMatchObject({ fallback: true });
  });
});

describe("the tier Auto picks", () => {
  it("is low on a software renderer, whatever the check read", () => {
    expect(benchTier(card({ fallback: true }), 0.5)).toBe("low");
  });

  it("leans low: low from a share of the budget, high only where high has room to spare, a tie the lower, never ultra", () => {
    expect(LOW_FROM_MS).toBeLessThan(BUDGET_MS);
    expect(HIGH_UNDER_MS * HIGH_COST).toBeLessThan(BUDGET_MS);
    expect(benchTier(card({}), LOW_FROM_MS)).toBe("low");
    expect(benchTier(card({}), LOW_FROM_MS - 0.1)).toBe("medium");
    expect(benchTier(card({}), HIGH_UNDER_MS)).toBe("medium");
    expect(benchTier(card({}), HIGH_UNDER_MS - 0.01)).toBe("high");
    expect(benchTier(card({}), 0.1)).toBe("high");
  });
});

describe("the hidden check", () => {
  const run = (
    cost: (n: number) => number,
    o: { hidden?: (n: number) => boolean; comes?: (n: number) => boolean; draws?: (n: number) => number } = {},
  ) => {
    let now = 0,
      drawn = 0,
      waited = 0;
    const out = timeFrames(
      {
        next: async (limit) => {
          waited++;
          const came = o.comes?.(waited) ?? true;
          if (!came) now += limit;
          return came;
        },
        draw: () => {
          const n = drawn++;
          now += cost(n);
          return o.draws?.(n) ?? 200;
        },
        settle: async () => {},
        hidden: () => o.hidden?.(drawn) ?? false,
      },
      2000,
      3,
      () => now,
    );
    return out.then((r) => ({ ...r, now, drawn, waited }));
  };

  it("waits for a new animation frame before each drawn frame, so each one draws the scene", async () => {
    const r = await run(() => 6);
    expect(r.waited).toBe(r.drawn);
  });

  it("skips the first frames (shader builds) and gives the median of the rest over its time", async () => {
    const r = await run((n) => (n < 3 ? 400 : n % 10 === 0 ? 90 : n % 2 ? 5 : 7));
    expect(r.ms).toBeGreaterThanOrEqual(5);
    expect(r.ms).toBeLessThanOrEqual(7);
    expect(r.now).toBeGreaterThanOrEqual(2000);
  });

  it("does not count a frame drawn while the page is hidden", async () => {
    const r = await run((n) => (n >= 20 && n < 40 ? 500 : 6), { hidden: (n) => n > 20 && n <= 40 });
    expect(r.ms).toBe(6);
  });

  it("reads as not measured when no frame was counted", async () => {
    expect((await run(() => 6, { hidden: () => true })).ms).toBeNull();
  });

  it("counts a frame that does not come within the limit on a page in view as that slow, so the card is Low", async () => {
    const r = await run(() => 6, { comes: () => false });
    expect([r.ms, r.drawn, r.waited]).toEqual([2000, 0, 5]);
    expect(benchTier(card({}), r.ms!)).toBe("low");
    expect((await run(() => 6, { comes: (n) => n !== 20 })).ms, "one late frame among quick ones").toBe(6);
  });

  it("ends unmeasured when the page is hidden, whatever was timed before it", async () => {
    const r = await run(() => 6, { comes: (n) => n < 50, hidden: (n) => n >= 49 });
    expect([r.ms, r.drawn, r.waited]).toEqual([null, 49, 50]);
  });

  it("gives the fewest draws of a timed frame, for the check against a play frame", async () => {
    expect((await run(() => 6, { draws: (n) => (n === 50 ? 12 : 230) })).leastDraws).toBe(12);
  });

  it("stops at a frame cap so a stuck clock cannot hang the load", async () => {
    const r = await run(() => 0);
    expect(r.ms).toBe(0);
    expect(r.drawn).toBeLessThanOrEqual(600);
  });
});

describe("the wait for an animation frame", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  const page = (hidden: boolean) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const heard = new Set<() => void>(),
      frames = new Map<number, () => void>();
    const doc = {
      hidden,
      addEventListener: (_: string, f: () => void) => heard.add(f),
      removeEventListener: (_: string, f: () => void) => heard.delete(f),
    };
    vi.stubGlobal("document", doc);
    vi.stubGlobal("requestAnimationFrame", (f: () => void) => {
      frames.set(1, f);
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", (n: number) => frames.delete(n));
    const turn = (hidden: boolean) => {
      doc.hidden = hidden;
      for (const f of [...heard]) f();
    };
    return {
      hide: () => turn(true),
      show: () => turn(false),
      draw: () => frames.get(1)!(),
      left: () => [heard.size, frames.size, vi.getTimerCount()],
    };
  };

  it("waits for the page to be in view, at once when it is", async () => {
    let p = page(false);
    await pageShown();
    expect(p.left()).toEqual([0, 0, 0]);
    p = page(true);
    let seen = false;
    const wait = pageShown().then(() => {
      seen = true;
    });
    p.hide();
    await Promise.resolve();
    expect(seen).toBe(false);
    p.show();
    await wait;
    expect(p.left()).toEqual([0, 0, 0]);
  });

  it("ends at the frame, at once on a hidden page, when the page is hidden, or at its limit, and leaves nothing behind", async () => {
    let p = page(false),
      wait = nextFrame(2000);
    p.draw();
    expect([await wait, p.left()]).toEqual([true, [0, 0, 0]]);
    p = page(true);
    expect([await nextFrame(), p.left()]).toEqual([false, [0, 0, 0]]);
    p = page(false);
    wait = nextFrame(2000);
    p.hide();
    expect([await wait, p.left()]).toEqual([false, [0, 0, 0]]);
    p = page(false);
    wait = nextFrame(2000);
    vi.advanceTimersByTime(2000);
    expect([await wait, p.left()]).toEqual([false, [0, 0, 0]]);
  });
});

describe("the page shown without WebGPU", () => {
  it("gives each way, in each browser, two short lines: what is wrong and what to try", () => {
    const browsers = [
      "Chrome/131.0 Safari/537.36 (Windows NT 10.0)",
      "X11; Linux x86_64 Chrome/131.0",
      "Windows NT 10.0; rv:140.0 Firefox/140.0",
      "Macintosh Version/18.5 Safari/605.1.15",
      "Other/1",
    ].map((ua) => browserOf(ua));
    for (const b of browsers)
      for (const why of [
        "missing",
        "insecure",
        "no-adapter",
        "compat-only",
        "adapter-threw",
        "device-failed",
      ] as NoGpu["why"][]) {
        const { title, step } = noWebGpuWords(why, b);
        expect(title.length + step.length, `${why} ${b.name}`).toBeLessThan(200);
        expect(step, why).toMatch(/Chrome|Firefox|driver|browser|https/);
      }
    const chrome = browsers[0];
    expect(noWebGpuWords("compat-only", chrome).title).toBe("Your graphics card is missing something Holdfast needs.");
    expect(noWebGpuWords("insecure", chrome).step).toBe("Open the game from its https address.");
  });
});

describe("the start order in the game page", () => {
  it("saves a software adapter's Low pick only after the device has been checked for loss", () => {
    const src = sourceText(new URL("../game.ts", import.meta.url));
    const lost = src.indexOf("const lost = started.lost()"),
      pick = src.indexOf('settings.autoPicked("low"');
    expect(lost).toBeGreaterThan(0);
    expect(pick).toBeGreaterThan(lost);
  });
  it("looks for a lost card after the last wait of the load, before the cover goes and the loop starts", () => {
    const src = sourceText(new URL("../game.ts", import.meta.url));
    expect(src).toMatch(/await shown\(""\); if \(gone\(\)\) return;/);
  });
  it("listens for a lost card from the engine's start on, before the packs and the door", () => {
    const src = sourceText(new URL("../game.ts", import.meta.url));
    const listens = src.indexOf("const gone = tellLost(started, (no) => { if (left) return; noWebGPU(door, no);");
    expect(listens).toBeGreaterThan(src.indexOf("started.running();"));
    for (const wait of ['await shown("surfaces")', "await packsReady()", "door.entered.then(", "await pageShown()"])
      expect(src.indexOf(wait), wait).toBeGreaterThan(listens);
    expect(src).toMatch(/await packsReady\(\);\s+if \(gone\(\)\) return;/);
  });
  it("tells of a lost card as it goes, once, and not of one the page destroyed", async () => {
    for (const lost of [{ why: "device-lost", detail: "" } as const, null]) {
      let go = () => {};
      const tell = vi.fn(),
        started = {
          device: {
            lost: new Promise<void>((r) => {
              go = r;
            }),
          } as unknown as GPUDevice,
          lost: () => null as NoGpu | null,
        };
      const gone = tellLost(started, tell);
      expect([gone(), tell.mock.calls.length]).toEqual([false, 0]);
      started.lost = () => lost;
      go();
      await Promise.resolve();
      expect(tell.mock.calls).toEqual(lost ? [[lost]] : []);
      expect([gone(), gone(), tell.mock.calls.length]).toEqual([!!lost, !!lost, lost ? 1 : 0]);
    }
  });
  it("waits for frames by nextFrame, saves no pick for a card started bare, and takes a check a hidden tab cut short before play's first frame", () => {
    const src = sourceText(new URL("../game.ts", import.meta.url));
    expect(src).toContain("await nextFrame();");
    expect(src).toContain("next: nextFrame,");
    expect(src).toContain("if (gone() || timed.ms === null) return;");
    expect(src).toContain("if (!gpuStart.bare) settings.autoPicked(tier");
    const load = src.indexOf('endLoad("played")'),
      again = src.search(
        /while \(score && autoDue\([^{]+\{ stageEl[^;]+; await pageShown\(\); await check\(frames\.scopeWarm\); if \(gone\(\)\) return;/,
      );
    expect(again).toBeGreaterThan(load);
    expect(src.indexOf('classList.add("done")', load)).toBeGreaterThan(again);
    expect(src.indexOf("renderer.setAnimationLoop(guarded(() =>")).toBeGreaterThan(again);
    expect(src).toContain('if (score) settings.showTier("medium", true);');
    expect(src).toContain("settings.showTier(tier, true);");
  });
});
