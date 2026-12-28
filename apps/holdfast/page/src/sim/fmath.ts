// The transcendental maths of the rules, written out so every engine (V8, JavaScriptCore, SpiderMonkey) and the Rust
// crate (rules/src/fmath.rs, pow.rs) give the same bits: an engine's own Math.sin, cos, exp and pow may differ in the
// last place, and from each other (atan2 too). Ports of fdlibm (FreeBSD/musl) as the crate has them. sqrt, abs, floor, round, min, max, sign, imul and fround are exact everywhere.

const F = new Float64Array(1),
  U = new Uint32Array(F.buffer);
if (new Uint8Array(new Uint16Array([1]).buffer)[0] !== 1) throw new Error("fmath assumes a little-endian engine");
const hi = (x: number): number => {
  F[0] = x;
  return U[1] | 0;
};
const lo = (x: number): number => {
  F[0] = x;
  return U[0];
};
const words = (h: number, l: number): number => {
  U[1] = h;
  U[0] = l;
  return F[0];
};
const withHi = (x: number, h: number): number => {
  F[0] = x;
  U[1] = h;
  return F[0];
};
const withLo = (x: number, l: number): number => {
  F[0] = x;
  U[0] = l;
  return F[0];
};

function fdHypot(a: number, b: number): number {
  const x = Math.abs(a),
    y = Math.abs(b);
  let max = 0,
    nan = false;
  if (x !== x) nan = true;
  else if (x > max) max = x;
  if (y !== y) nan = true;
  else if (y > max) max = y;
  if (max === Infinity) return Infinity;
  if (nan) return NaN;
  if (max === 0) return 0;
  let n = x / max,
    s = n * n,
    sum = s,
    comp = sum - 0 - s;
  n = y / max;
  s = n * n - comp;
  const pre = sum + s;
  return Math.sqrt(pre) * max;
}

const S1 = -1.66666666666666324348e-1,
  S2 = 8.33333333332248946124e-3,
  S3 = -1.98412698298579493134e-4,
  S4 = 2.75573137070700676789e-6,
  S5 = -2.50507602534068634195e-8,
  S6 = 1.58969099521155010221e-10;
function kSin(x: number, y: number, iy: number): number {
  const z = x * x,
    w = z * z,
    r = S2 + z * (S3 + z * S4) + z * w * (S5 + z * S6),
    v = z * x;
  return iy === 0 ? x + v * (S1 + z * r) : x - (z * (0.5 * y - v * r) - y - v * S1);
}
const C1 = 4.16666666666666019037e-2,
  C2 = -1.38888888888741095749e-3,
  C3 = 2.48015872894767294178e-5,
  C4 = -2.75573143513906633035e-7,
  C5 = 2.0875723212981748279e-9,
  C6 = -1.13596475577881948265e-11;
function kCos(x: number, y: number): number {
  const z = x * x,
    w = z * z,
    r = z * (C1 + z * (C2 + z * C3)) + w * w * (C4 + z * (C5 + z * C6)),
    hz = 0.5 * z,
    w1 = 1 - hz;
  return w1 + (1 - w1 - hz + (z * r - x * y));
}

const TO_INT = 1.5 / 2.2204460492503131e-16,
  INV_PIO2 = 6.36619772367581382433e-1;
const PIO2_1 = 1.57079632673412561417,
  PIO2_1T = 6.07710050650619224932e-11,
  PIO2_2 = 6.0771005063039659766e-11;
const PIO2_2T = 2.02226624879595063154e-21,
  PIO2_3 = 2.0222662487111664558e-21,
  PIO2_3T = 8.47842766036889956997e-32;
let rn = 0,
  ry0 = 0,
  ry1 = 0;

function medium(x: number, ix: number): void {
  const fn = x * INV_PIO2 + TO_INT - TO_INT;
  const n = fn | 0;
  let r = x - fn * PIO2_1,
    w = fn * PIO2_1T,
    y0 = r - w;
  const ex = ix >>> 20;
  if (ex - ((hi(y0) >>> 20) & 0x7ff) > 16) {
    let t = r;
    w = fn * PIO2_2;
    r = t - w;
    w = fn * PIO2_2T - (t - r - w);
    y0 = r - w;
    if (ex - ((hi(y0) >>> 20) & 0x7ff) > 49) {
      t = r;
      w = fn * PIO2_3;
      r = t - w;
      w = fn * PIO2_3T - (t - r - w);
      y0 = r - w;
    }
  }
  rn = n;
  ry0 = y0;
  ry1 = r - y0 - w;
}

function near(x: number, k: number, neg: boolean, n: number): void {
  if (!neg) {
    const z = x - k * PIO2_1,
      y0 = z - k * PIO2_1T;
    rn = n;
    ry0 = y0;
    ry1 = z - y0 - k * PIO2_1T;
  } else {
    const z = x + k * PIO2_1,
      y0 = z + k * PIO2_1T;
    rn = -n;
    ry0 = y0;
    ry1 = z - y0 + k * PIO2_1T;
  }
}

/** x reduced by multiples of π/2 into rn, ry0, ry1; NaN past 2^20·π/2, as the crate keeps only this path. */
function remPio2(x: number): void {
  const h = hi(x),
    neg = h < 0,
    ix = h & 0x7fffffff;
  if (ix <= 0x400f6a7a) {
    if ((ix & 0xfffff) === 0x921fb) return medium(x, ix);
    return ix <= 0x4002d97c ? near(x, 1, neg, 1) : near(x, 2, neg, 2);
  }
  if (ix <= 0x401c463b) {
    if (ix <= 0x4015fdbc) {
      if (ix === 0x4012d97c) return medium(x, ix);
      return near(x, 3, neg, 3);
    }
    if (ix === 0x401921fb) return medium(x, ix);
    return near(x, 4, neg, 4);
  }
  if (ix < 0x413921fb) return medium(x, ix);
  rn = 0;
  ry0 = NaN;
  ry1 = NaN;
}

function fdSin(x: number): number {
  const ix = hi(x) & 0x7fffffff;
  if (ix <= 0x3fe921fb) return ix < 0x3e500000 ? x : kSin(x, 0, 0);
  if (ix >= 0x7ff00000) return x - x;
  remPio2(x);
  switch (rn & 3) {
    case 0:
      return kSin(ry0, ry1, 1);
    case 1:
      return kCos(ry0, ry1);
    case 2:
      return -kSin(ry0, ry1, 1);
    default:
      return -kCos(ry0, ry1);
  }
}

function fdCos(x: number): number {
  const ix = hi(x) & 0x7fffffff;
  if (ix <= 0x3fe921fb) return ix < 0x3e46a09e ? 1 : kCos(x, 0);
  if (ix >= 0x7ff00000) return x - x;
  remPio2(x);
  switch (rn & 3) {
    case 0:
      return kCos(ry0, ry1);
    case 1:
      return -kSin(ry0, ry1, 1);
    case 2:
      return -kCos(ry0, ry1);
    default:
      return kSin(ry0, ry1, 1);
  }
}

const X1P1023 = words(0x7fe00000, 0),
  X1P53 = words(0x43400000, 0),
  X1P_1022 = words(0x00100000, 0);
function scalbn(x: number, n: number): number {
  if (n > 1023) {
    x *= X1P1023;
    n -= 1023;
    if (n > 1023) {
      x *= X1P1023;
      n -= 1023;
      if (n > 1023) n = 1023;
    }
  } else if (n < -1022) {
    x *= X1P_1022 * X1P53;
    n += 1022 - 53;
    if (n < -1022) {
      x *= X1P_1022 * X1P53;
      n += 1022 - 53;
      if (n < -1022) n = -1022;
    }
  }
  return x * words((0x3ff + n) << 20, 0);
}

const LN2HI = 6.9314718036912381649e-1,
  LN2LO = 1.90821492927058770002e-10,
  INVLN2 = 1.442695040888963387;
const P1 = 1.66666666666666019037e-1,
  P2 = -2.77777777770155933842e-3,
  P3 = 6.61375632143793436117e-5,
  P4 = -1.6533902205465251539e-6,
  P5 = 4.13813679705723846039e-8;

function fdExp(x: number): number {
  const h = hi(x),
    sign = h >>> 31,
    hx = h & 0x7fffffff;
  if (hx >= 0x4086232b) {
    if (x !== x) return x;
    if (x > 709.782712893383973096) return x * X1P1023;
    if (x < -745.13321910194110842) return 0;
  }
  let hiPart: number, loPart: number, k: number;
  if (hx > 0x3fd62e42) {
    k = hx >= 0x3ff0a2b2 ? (INVLN2 * x + (sign ? -0.5 : 0.5)) | 0 : 1 - sign - sign;
    hiPart = x - k * LN2HI;
    loPart = k * LN2LO;
    x = hiPart - loPart;
  } else if (hx > 0x3e300000) {
    k = 0;
    hiPart = x;
    loPart = 0;
  } else return 1 + x;
  const xx = x * x,
    c = x - xx * (P1 + xx * (P2 + xx * (P3 + xx * (P4 + xx * P5))));
  const y = 1 + ((x * c) / (2 - c) - loPart + hiPart);
  return k === 0 ? y : scalbn(y, k);
}

const BP = [1, 1.5],
  DP_H = [0, 5.84962487220764160156e-1],
  DP_L = [0, 1.35003920212974897128e-8];
const TWO53 = 9007199254740992,
  HUGE = 1e300,
  TINY = 1e-300;
const L1 = 5.99999999999994648725e-1,
  L2 = 4.28571428578550184252e-1,
  L3 = 3.33333329818377432918e-1,
  L4 = 2.72728123808534006489e-1,
  L5 = 2.30660745775561754067e-1,
  L6 = 2.06975017800338417784e-1;
const LG2 = 6.93147180559945286227e-1,
  LG2_H = 6.93147182464599609375e-1,
  LG2_L = -1.90465429995776804525e-9,
  OVT = 8.0085662595372944372e-17;
const CP = 9.61796693925975554329e-1,
  CP_H = 9.61796700954437255859e-1,
  CP_L = -7.02846165095275826516e-9;
const IVLN2 = 1.442695040888963387,
  IVLN2_H = 1.44269502162933349609,
  IVLN2_L = 1.92596299112661746887e-8;

/** fdlibm's e_pow.c as rules/src/pow.rs has it, with JavaScript's NaN for pow(1, NaN) and pow(±1, ±Infinity). */
function fdPow(x: number, y: number): number {
  let t1: number, t2: number;
  const hx = hi(x),
    lx = lo(x),
    hy = hi(y),
    ly = lo(y);
  let ix = hx & 0x7fffffff;
  const iy = hy & 0x7fffffff;
  if ((iy | ly) === 0) return 1;
  if (y !== y || ((y === Infinity || y === -Infinity) && Math.abs(x) === 1)) return NaN;
  if (hx === 0x3ff00000 && lx === 0) return 1;
  if (ix > 0x7ff00000 || (ix === 0x7ff00000 && lx !== 0) || iy > 0x7ff00000 || (iy === 0x7ff00000 && ly !== 0))
    return x + y;
  let yisint = 0,
    k: number,
    j: number;
  if (hx < 0) {
    if (iy >= 0x43400000) yisint = 2;
    else if (iy >= 0x3ff00000) {
      k = (iy >> 20) - 0x3ff;
      if (k > 20) {
        j = (ly >>> (52 - k)) | 0;
        if (j << (52 - k) === (ly | 0)) yisint = 2 - (j & 1);
      } else if (ly === 0) {
        j = iy >> (20 - k);
        if (j << (20 - k) === iy) yisint = 2 - (j & 1);
      }
    }
  }
  if (ly === 0) {
    if (iy === 0x7ff00000) {
      if (((ix - 0x3ff00000) | lx) === 0) return 1;
      if (ix >= 0x3ff00000) return hy >= 0 ? y : 0;
      return hy >= 0 ? 0 : -y;
    }
    if (iy === 0x3ff00000) return hy >= 0 ? x : 1 / x;
    if (hy === 0x40000000) return x * x;
    if (hy === 0x3fe00000 && hx >= 0) return Math.sqrt(x);
  }
  let ax = Math.abs(x);
  if (lx === 0 && (ix === 0x7ff00000 || ix === 0 || ix === 0x3ff00000)) {
    let z = ax;
    if (hy < 0) z = 1 / z;
    if (hx < 0) {
      if (((ix - 0x3ff00000) | yisint) === 0) z = (z - z) / (z - z);
      else if (yisint === 1) z = -z;
    }
    return z;
  }
  let s = 1;
  if (hx < 0) {
    if (yisint === 0) return (x - x) / (x - x);
    if (yisint === 1) s = -1;
  }
  if (iy > 0x41e00000) {
    if (iy > 0x43f00000) {
      if (ix <= 0x3fefffff) return hy < 0 ? HUGE * HUGE : TINY * TINY;
      if (ix >= 0x3ff00000) return hy > 0 ? HUGE * HUGE : TINY * TINY;
    }
    if (ix < 0x3fefffff) return hy < 0 ? s * HUGE * HUGE : s * TINY * TINY;
    if (ix > 0x3ff00000) return hy > 0 ? s * HUGE * HUGE : s * TINY * TINY;
    const t = ax - 1,
      w = t * t * (0.5 - t * (0.3333333333333333333333 - t * 0.25));
    const u = IVLN2_H * t,
      v = t * IVLN2_L - w * IVLN2;
    t1 = withLo(u + v, 0);
    t2 = v - (t1 - u);
  } else {
    let n = 0;
    if (ix < 0x00100000) {
      ax *= TWO53;
      n -= 53;
      ix = hi(ax);
    }
    n += (ix >> 20) - 0x3ff;
    j = ix & 0x000fffff;
    ix = j | 0x3ff00000;
    if (j <= 0x3988e) k = 0;
    else if (j < 0xbb67a) k = 1;
    else {
      k = 0;
      n += 1;
      ix -= 0x00100000;
    }
    ax = withHi(ax, ix);
    const u = ax - BP[k],
      v = 1 / (ax + BP[k]),
      ss = u * v,
      sH = withLo(ss, 0);
    let tH = words(((ix >>> 1) | 0x20000000) + 0x00080000 + (k << 18), 0);
    let tL = ax - (tH - BP[k]);
    const sL = v * (u - sH * tH - sH * tL);
    let s2 = ss * ss;
    let r = s2 * s2 * (L1 + s2 * (L2 + s2 * (L3 + s2 * (L4 + s2 * (L5 + s2 * L6)))));
    r += sL * (sH + ss);
    s2 = sH * sH;
    tH = withLo(3 + s2 + r, 0);
    tL = r - (tH - 3 - s2);
    const u2 = sH * tH,
      v2 = sL * tH + tL * ss;
    const pH = withLo(u2 + v2, 0),
      pL = v2 - (pH - u2);
    const zH = CP_H * pH,
      zL = CP_L * pH + pL * CP + DP_L[k];
    const t = n;
    t1 = withLo(zH + zL + DP_H[k] + t, 0);
    t2 = zL - (t1 - t - DP_H[k] - zH);
  }
  const y1 = withLo(y, 0),
    pL = (y - y1) * t1 + y * t2;
  let pH = y1 * t1;
  let z = pL + pH;
  j = hi(z);
  const i0 = lo(z) | 0;
  if (j >= 0x40900000) {
    if (((j - 0x40900000) | i0) !== 0) return s * HUGE * HUGE;
    if (pL + OVT > z - pH) return s * HUGE * HUGE;
  } else if ((j & 0x7fffffff) >= 0x4090cc00) {
    if ((((j >>> 0) - 0xc090cc00) | i0) !== 0) return s * TINY * TINY;
    if (pL <= z - pH) return s * TINY * TINY;
  }
  const i = j & 0x7fffffff;
  k = (i >> 20) - 0x3ff;
  let n = 0;
  if (i > 0x3fe00000) {
    n = (j + (0x00100000 >> (k + 1))) | 0;
    k = ((n & 0x7fffffff) >> 20) - 0x3ff;
    const t = words(n & ~(0x000fffff >> k), 0);
    n = ((n & 0x000fffff) | 0x00100000) >> (20 - k);
    if (j < 0) n = -n;
    pH -= t;
  }
  const t = withLo(pL + pH, 0),
    u = t * LG2_H,
    v = (pL - (t - pH)) * LG2 + t * LG2_L;
  z = u + v;
  const w = v - (z - u),
    tt = z * z,
    tz = z - tt * (P1 + tt * (P2 + tt * (P3 + tt * (P4 + tt * P5))));
  const r = (z * tz) / (tz - 2) - (w + z * w);
  z = 1 - (r - z);
  j = (hi(z) + (n << 20)) | 0;
  z = j >> 20 <= 0 ? scalbn(z, n) : withHi(z, j);
  return s * z;
}

const ATANHI = [4.63647609000806093515e-1, 7.85398163397448278999e-1, 9.82793723247329054082e-1, 1.570796326794896558];
const ATANLO = [
  2.26987774529616870924e-17, 3.06161699786838301793e-17, 1.39033110312309984516e-17, 6.12323399573676603587e-17,
];
const AT = [
  3.33333333333329318027e-1, -1.99999999998764832476e-1, 1.42857142725034663711e-1, -1.1111110405462355788e-1,
  9.09088713343650656196e-2, -7.69187620504482999495e-2, 6.66107313738753120669e-2, -5.83357013379057348645e-2,
  4.97687799461593236017e-2, -3.6531572744216915527e-2, 1.62858201153657823623e-2,
];
// 2^-120: fdlibm adds it to raise inexact; the sum rounds to atanhi[3].
const TINY_120 = 7.52316384526264005099991383822e-37;

/** fdlibm's s_atan.c as rules/src/fmath.rs has it. */
function fdAtan(x: number): number {
  let ix = hi(x);
  const sign = ix >>> 31;
  ix &= 0x7fffffff;
  if (ix >= 0x44100000) {
    if (x !== x) return x;
    const z = ATANHI[3] + TINY_120;
    return sign ? -z : z;
  }
  let id: number;
  if (ix < 0x3fdc0000) {
    if (ix < 0x3e400000) return x;
    id = -1;
  } else {
    x = Math.abs(x);
    if (ix < 0x3ff30000) {
      if (ix < 0x3fe60000) {
        id = 0;
        x = (2 * x - 1) / (2 + x);
      } else {
        id = 1;
        x = (x - 1) / (x + 1);
      }
    } else if (ix < 0x40038000) {
      id = 2;
      x = (x - 1.5) / (1 + 1.5 * x);
    } else {
      id = 3;
      x = -1 / x;
    }
  }
  const z = x * x,
    w = z * z;
  const s1 = z * (AT[0] + w * (AT[2] + w * (AT[4] + w * (AT[6] + w * (AT[8] + w * AT[10])))));
  const s2 = w * (AT[1] + w * (AT[3] + w * (AT[5] + w * (AT[7] + w * AT[9]))));
  if (id < 0) return x - x * (s1 + s2);
  const r = ATANHI[id] - (x * (s1 + s2) - ATANLO[id] - x);
  return sign ? -r : r;
}

const PI = 3.141592653589793116,
  PI_LO = 1.2246467991473531772e-16;
/** fdlibm's e_atan2.c (musl's, as rules/src/fmath.rs has it). V8's Math.atan2 differs from it on about 1% of arguments. */
function fdAtan2(y: number, x: number): number {
  if (x !== x || y !== y) return x + y;
  let ix = hi(x),
    iy = hi(y);
  const lx = lo(x),
    ly = lo(y);
  if (((ix - 0x3ff00000) | lx) === 0) return fdAtan(y);
  const m = ((iy >>> 31) & 1) | ((ix >>> 30) & 2);
  ix &= 0x7fffffff;
  iy &= 0x7fffffff;
  if ((iy | ly) === 0) return m < 2 ? y : m === 2 ? PI : -PI;
  if ((ix | lx) === 0) return m & 1 ? -PI / 2 : PI / 2;
  if (ix === 0x7ff00000) {
    if (iy === 0x7ff00000) return [PI / 4, -PI / 4, (3 * PI) / 4, (-3 * PI) / 4][m];
    return [0, -0, PI, -PI][m];
  }
  if (ix + (64 << 20) < iy || iy === 0x7ff00000) return m & 1 ? -PI / 2 : PI / 2;
  const z = m & 2 && iy + (64 << 20) < ix ? 0 : fdAtan(Math.abs(y / x));
  return m === 0 ? z : m === 1 ? -z : m === 2 ? PI - (z - PI_LO) : z - PI_LO - PI;
}

export const sin = fdSin,
  cos = fdCos,
  exp = fdExp,
  pow = fdPow,
  hypot = fdHypot,
  atan2 = fdAtan2;
