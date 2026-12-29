//! A record with every kind of field, for the tests of both sides.

super::record! {
    pub struct Inner {
        pub last: u32,
    }
    pub struct Every {
        pub a: u32,
        pub b: i32,
        pub c: u64,
        pub d: i64,
        pub e: u128,
        pub f: i128,
        pub g: bool,
        pub account: Address,
        pub contract: Address,
        pub h: BytesN<3>,
        pub inner: Inner,
    }
}

#[rustfmt::skip]
pub const BYTES: [u8; 152] = [
    0, 0, 0, 1,
    255, 255, 255, 254,
    0, 0, 0, 0, 0, 0, 0, 3,
    255, 255, 255, 255, 255, 255, 255, 252,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 5,
    255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 250,
    1,
    0, 0, 0, 18, 0, 0, 0, 0, 0, 0, 0, 0,
    7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7,
    0, 0, 0, 18, 0, 0, 0, 1,
    8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 0, 0, 0, 0,
    9, 9, 9,
    0, 0, 0, 10,
];
