//! JavaScript-exact min, max and hypot, and fdlibm's sin, cos, exp and atan2, so every engine and CPU
//! agrees bit for bit. sin and cos return NaN beyond |x| = 2^20 * pi/2.
//!
//! The fdlibm kernels follow the `libm` crate (MIT) and musl (MIT). Their source carries this notice:
//! ====================================================
//! Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved.
//!
//! Developed at SunPro, a Sun Microsystems, Inc. business.
//! Permission to use, copy, modify, and distribute this
//! software is freely granted, provided that this notice
//! is preserved.
//! ====================================================

/// JavaScript's Math.min: NaN wins, and -0 is below +0.
#[inline]
pub fn jmin(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a < b {
        a
    } else if b < a {
        b
    } else if a.is_sign_negative() {
        a
    } else {
        b
    }
}

/// JavaScript's Math.max: NaN wins, and +0 is above -0.
#[inline]
pub fn jmax(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a > b {
        a
    } else if b > a {
        b
    } else if a.is_sign_positive() {
        a
    } else {
        b
    }
}

pub fn hypot(a: f64, b: f64) -> f64 {
    let (x, y) = (a.abs(), b.abs());
    let mut max = 0.0;
    let mut nan = false;
    for v in [x, y] {
        if v.is_nan() {
            nan = true
        } else if v > max {
            max = v
        }
    }
    if max == f64::INFINITY {
        return f64::INFINITY;
    }
    if nan {
        return f64::NAN;
    }
    if max == 0.0 {
        return 0.0;
    }
    let (mut sum, mut comp) = (0.0f64, 0.0f64);
    for v in [x, y] {
        let n = v / max;
        let summand = n * n - comp;
        let pre = sum + summand;
        comp = (pre - sum) - summand;
        sum = pre;
    }
    sum.sqrt() * max
}

pub fn hypot3(a: f64, b: f64, c: f64) -> f64 {
    let v = [a.abs(), b.abs(), c.abs()];
    let mut max = 0.0;
    let mut nan = false;
    for x in v {
        if x.is_nan() {
            nan = true
        } else if x > max {
            max = x
        }
    }
    if max == f64::INFINITY {
        return f64::INFINITY;
    }
    if nan {
        return f64::NAN;
    }
    if max == 0.0 {
        return 0.0;
    }
    let (mut sum, mut comp) = (0.0f64, 0.0f64);
    for x in v {
        let n = x / max;
        let summand = n * n - comp;
        let pre = sum + summand;
        comp = (pre - sum) - summand;
        sum = pre;
    }
    sum.sqrt() * max
}

/// fdlibm's atan2 (musl's e_atan2.c).
pub use self::fd::atan2;
pub use self::fd::{cos, exp, sin};

#[allow(clippy::excessive_precision)]
pub mod fd {
    const S1: f64 = -1.66666666666666324348e-01;
    const S2: f64 = 8.33333333332248946124e-03;
    const S3: f64 = -1.98412698298579493134e-04;
    const S4: f64 = 2.75573137070700676789e-06;
    const S5: f64 = -2.50507602534068634195e-08;
    const S6: f64 = 1.58969099521155010221e-10;
    fn k_sin(x: f64, y: f64, iy: i32) -> f64 {
        let z = x * x;
        let w = z * z;
        let r = S2 + z * (S3 + z * S4) + z * w * (S5 + z * S6);
        let v = z * x;
        if iy == 0 {
            x + v * (S1 + z * r)
        } else {
            x - ((z * (0.5 * y - v * r) - y) - v * S1)
        }
    }

    const C1: f64 = 4.16666666666666019037e-02;
    const C2: f64 = -1.38888888888741095749e-03;
    const C3: f64 = 2.48015872894767294178e-05;
    const C4: f64 = -2.75573143513906633035e-07;
    const C5: f64 = 2.08757232129817482790e-09;
    const C6: f64 = -1.13596475577881948265e-11;
    fn k_cos(x: f64, y: f64) -> f64 {
        let z = x * x;
        let w = z * z;
        let r = z * (C1 + z * (C2 + z * C3)) + w * w * (C4 + z * (C5 + z * C6));
        let hz = 0.5 * z;
        let w = 1.0 - hz;
        w + (((1.0 - w) - hz) + (z * r - x * y))
    }

    const TO_INT: f64 = 1.5 / 2.2204460492503131e-16;
    const INV_PIO2: f64 = 6.36619772367581382433e-01;
    const PIO2_1: f64 = 1.57079632673412561417e+00;
    const PIO2_1T: f64 = 6.07710050650619224932e-11;
    const PIO2_2: f64 = 6.07710050630396597660e-11;
    const PIO2_2T: f64 = 2.02226624879595063154e-21;
    const PIO2_3: f64 = 2.02226624871116645580e-21;
    const PIO2_3T: f64 = 8.47842766036889956997e-32;

    fn medium(x: f64, ix: u32) -> (i32, f64, f64) {
        let f_n = (x * INV_PIO2 + TO_INT) - TO_INT;
        let n = f_n as i32;
        let mut r = x - f_n * PIO2_1;
        let mut w = f_n * PIO2_1T;
        let mut y0 = r - w;
        let ex = (ix >> 20) as i32;
        let ey = (y0.to_bits() >> 52) as i32 & 0x7ff;
        if ex - ey > 16 {
            let t = r;
            w = f_n * PIO2_2;
            r = t - w;
            w = f_n * PIO2_2T - ((t - r) - w);
            y0 = r - w;
            let ey = (y0.to_bits() >> 52) as i32 & 0x7ff;
            if ex - ey > 49 {
                let t = r;
                w = f_n * PIO2_3;
                r = t - w;
                w = f_n * PIO2_3T - ((t - r) - w);
                y0 = r - w;
            }
        }
        (n, y0, (r - y0) - w)
    }

    fn near(x: f64, k: f64, sign: bool, n: i32) -> (i32, f64, f64) {
        if !sign {
            let z = x - k * PIO2_1;
            let y0 = z - k * PIO2_1T;
            (n, y0, (z - y0) - k * PIO2_1T)
        } else {
            let z = x + k * PIO2_1;
            let y0 = z + k * PIO2_1T;
            (-n, y0, (z - y0) + k * PIO2_1T)
        }
    }

    fn rem_pio2(x: f64) -> (i32, f64, f64) {
        let sign = (x.to_bits() >> 63) != 0;
        let ix = (x.to_bits() >> 32) as u32 & 0x7fffffff;
        if ix <= 0x400f6a7a {
            if (ix & 0xfffff) == 0x921fb {
                return medium(x, ix);
            }
            return if ix <= 0x4002d97c { near(x, 1.0, sign, 1) } else { near(x, 2.0, sign, 2) };
        }
        if ix <= 0x401c463b {
            if ix <= 0x4015fdbc {
                if ix == 0x4012d97c {
                    return medium(x, ix);
                }
                return near(x, 3.0, sign, 3);
            }
            if ix == 0x401921fb {
                return medium(x, ix);
            }
            return near(x, 4.0, sign, 4);
        }
        if ix < 0x413921fb {
            return medium(x, ix);
        }
        (0, f64::NAN, f64::NAN)
    }

    pub fn sin(x: f64) -> f64 {
        let ix = (x.to_bits() >> 32) as u32 & 0x7fffffff;
        if ix <= 0x3fe921fb {
            if ix < 0x3e500000 {
                return x;
            }
            return k_sin(x, 0.0, 0);
        }
        if ix >= 0x7ff00000 {
            return x - x;
        }
        let (n, y0, y1) = rem_pio2(x);
        match n & 3 {
            0 => k_sin(y0, y1, 1),
            1 => k_cos(y0, y1),
            2 => -k_sin(y0, y1, 1),
            _ => -k_cos(y0, y1),
        }
    }

    pub fn cos(x: f64) -> f64 {
        let ix = (x.to_bits() >> 32) as u32 & 0x7fffffff;
        if ix <= 0x3fe921fb {
            if ix < 0x3e46a09e && x as i32 == 0 {
                return 1.0;
            }
            return k_cos(x, 0.0);
        }
        if ix >= 0x7ff00000 {
            return x - x;
        }
        let (n, y0, y1) = rem_pio2(x);
        match n & 3 {
            0 => k_cos(y0, y1),
            1 => -k_sin(y0, y1, 1),
            2 => -k_cos(y0, y1),
            _ => k_sin(y0, y1, 1),
        }
    }

    const ATANHI: [f64; 4] = [
        4.63647609000806093515e-01,
        7.85398163397448278999e-01,
        9.82793723247329054082e-01,
        1.57079632679489655800e+00,
    ];
    const ATANLO: [f64; 4] = [
        2.26987774529616870924e-17,
        3.06161699786838301793e-17,
        1.39033110312309984516e-17,
        6.12323399573676603587e-17,
    ];
    const AT: [f64; 11] = [
        3.33333333333329318027e-01,
        -1.99999999998764832476e-01,
        1.42857142725034663711e-01,
        -1.11111104054623557880e-01,
        9.09088713343650656196e-02,
        -7.69187620504482999495e-02,
        6.66107313738753120669e-02,
        -5.83357013379057348645e-02,
        4.97687799461593236017e-02,
        -3.65315727442169155270e-02,
        1.62858201153657823623e-02,
    ];

    pub fn atan(mut x: f64) -> f64 {
        let ix = (x.to_bits() >> 32) as u32;
        let sign = ix >> 31;
        let ix = ix & 0x7fffffff;
        if ix >= 0x44100000 {
            if x.is_nan() {
                return x;
            }
            let z = ATANHI[3] + f32::from_bits(0x03800000) as f64;
            return if sign != 0 { -z } else { z };
        }
        let id: i32;
        if ix < 0x3fdc0000 {
            if ix < 0x3e400000 {
                return x;
            }
            id = -1;
        } else {
            x = x.abs();
            if ix < 0x3ff30000 {
                if ix < 0x3fe60000 {
                    id = 0;
                    x = (2.0 * x - 1.0) / (2.0 + x)
                } else {
                    id = 1;
                    x = (x - 1.0) / (x + 1.0)
                }
            } else if ix < 0x40038000 {
                id = 2;
                x = (x - 1.5) / (1.0 + 1.5 * x)
            } else {
                id = 3;
                x = -1.0 / x
            }
        }
        let z = x * x;
        let w = z * z;
        let s1 = z * (AT[0] + w * (AT[2] + w * (AT[4] + w * (AT[6] + w * (AT[8] + w * AT[10])))));
        let s2 = w * (AT[1] + w * (AT[3] + w * (AT[5] + w * (AT[7] + w * AT[9]))));
        if id < 0 {
            return x - x * (s1 + s2);
        }
        let z = ATANHI[id as usize] - (x * (s1 + s2) - ATANLO[id as usize] - x);
        if sign != 0 {
            -z
        } else {
            z
        }
    }

    const PI: f64 = 3.1415926535897931160E+00;
    const PI_LO: f64 = 1.2246467991473531772E-16;
    pub fn atan2(y: f64, x: f64) -> f64 {
        if x.is_nan() || y.is_nan() {
            return x + y;
        }
        let (xb, yb) = (x.to_bits(), y.to_bits());
        let (mut ix, lx, mut iy, ly) = ((xb >> 32) as u32, xb as u32, (yb >> 32) as u32, yb as u32);
        if (ix.wrapping_sub(0x3ff00000) | lx) == 0 {
            return atan(y);
        }
        let m = ((iy >> 31) & 1) | ((ix >> 30) & 2);
        ix &= 0x7fffffff;
        iy &= 0x7fffffff;
        if (iy | ly) == 0 {
            return match m {
                0 | 1 => y,
                2 => PI,
                _ => -PI,
            };
        }
        if (ix | lx) == 0 {
            return if m & 1 != 0 { -PI / 2.0 } else { PI / 2.0 };
        }
        if ix == 0x7ff00000 {
            return if iy == 0x7ff00000 {
                match m {
                    0 => PI / 4.0,
                    1 => -PI / 4.0,
                    2 => 3.0 * PI / 4.0,
                    _ => -3.0 * PI / 4.0,
                }
            } else {
                match m {
                    0 => 0.0,
                    1 => -0.0,
                    2 => PI,
                    _ => -PI,
                }
            };
        }
        if ix + (64 << 20) < iy || iy == 0x7ff00000 {
            return if m & 1 != 0 { -PI / 2.0 } else { PI / 2.0 };
        }
        let z = if (m & 2) != 0 && iy + (64 << 20) < ix { 0.0 } else { atan((y / x).abs()) };
        match m {
            0 => z,
            1 => -z,
            2 => PI - (z - PI_LO),
            _ => (z - PI_LO) - PI,
        }
    }

    pub fn scalbn(mut x: f64, mut n: i32) -> f64 {
        let x1p1023 = f64::from_bits(0x7fe0000000000000);
        let x1p53 = f64::from_bits(0x4340000000000000);
        let x1p_1022 = f64::from_bits(0x0010000000000000);
        if n > 1023 {
            x *= x1p1023;
            n -= 1023;
            if n > 1023 {
                x *= x1p1023;
                n -= 1023;
                if n > 1023 {
                    n = 1023
                }
            }
        } else if n < -1022 {
            x *= x1p_1022 * x1p53;
            n += 1022 - 53;
            if n < -1022 {
                x *= x1p_1022 * x1p53;
                n += 1022 - 53;
                if n < -1022 {
                    n = -1022
                }
            }
        }
        x * f64::from_bits(((0x3ff + n) as u64) << 52)
    }

    const LN2HI: f64 = 6.93147180369123816490e-01;
    const LN2LO: f64 = 1.90821492927058770002e-10;
    const INVLN2: f64 = 1.44269504088896338700e+00;
    const P1: f64 = 1.66666666666666019037e-01;
    const P2: f64 = -2.77777777770155933842e-03;
    const P3: f64 = 6.61375632143793436117e-05;
    const P4: f64 = -1.65339022054652515390e-06;
    const P5: f64 = 4.13813679705723846039e-08;

    pub fn exp(mut x: f64) -> f64 {
        let mut hx = (x.to_bits() >> 32) as u32;
        let sign = (hx >> 31) as i32;
        hx &= 0x7fffffff;
        if hx >= 0x4086232b {
            if x.is_nan() {
                return x;
            }
            if x > 709.782712893383973096 {
                return x * f64::from_bits(0x7fe0000000000000);
            }
            if x < -745.13321910194110842 {
                return 0.0;
            }
        }
        let (hi, lo, k);
        if hx > 0x3fd62e42 {
            k = if hx >= 0x3ff0a2b2 { (INVLN2 * x + [0.5, -0.5][sign as usize]) as i32 } else { 1 - sign - sign };
            hi = x - k as f64 * LN2HI;
            lo = k as f64 * LN2LO;
            x = hi - lo;
        } else if hx > 0x3e300000 {
            k = 0;
            hi = x;
            lo = 0.0;
        } else {
            return 1.0 + x;
        }
        let xx = x * x;
        let c = x - xx * (P1 + xx * (P2 + xx * (P3 + xx * (P4 + xx * P5))));
        let y = 1.0 + (x * c / (2.0 - c) - lo + hi);
        if k == 0 {
            y
        } else {
            scalbn(y, k)
        }
    }
}
