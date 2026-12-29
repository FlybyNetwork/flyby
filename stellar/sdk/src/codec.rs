//! How a record becomes the bytes that travel. Both contracts use this file: `engine/sdk/src/codec.rs` is a link to it.
//! Its functions are inlined, so that a contract without a `record!` is built into the same bytes as without this file.

use crate::fields::Env;

/// A field of a record, which always takes the same number of bytes.
pub trait Field: Sized {
    const SIZE: usize;
    /// `bytes` are `SIZE` zeros.
    fn write(&self, bytes: &mut [u8]);
    /// None if `bytes` are no such field. A session can commit anything.
    fn read(env: &Env, bytes: &[u8]) -> Option<Self>;
}

macro_rules! numbers {
    ($($number:ty)*) => {$(
        impl Field for $number {
            const SIZE: usize = core::mem::size_of::<$number>();
            #[inline]
            fn write(&self, bytes: &mut [u8]) {
                bytes.copy_from_slice(&self.to_be_bytes());
            }
            #[inline]
            fn read(_: &Env, bytes: &[u8]) -> Option<Self> {
                Some(<$number>::from_be_bytes(bytes.try_into().ok()?))
            }
        }
    )*};
}
numbers!(u32 i32 u64 i64 u128 i128);

impl Field for bool {
    const SIZE: usize = 1;
    #[inline]
    fn write(&self, bytes: &mut [u8]) {
        bytes[0] = *self as u8;
    }
    #[inline]
    fn read(_: &Env, bytes: &[u8]) -> Option<Self> {
        match bytes {
            [0] => Some(false),
            [1] => Some(true),
            _ => None,
        }
    }
}

pub fn put<T: Field>(field: &T, bytes: &mut &mut [u8]) {
    let (here, rest) = core::mem::take(bytes).split_at_mut(T::SIZE);
    field.write(here);
    *bytes = rest;
}

pub fn take<T: Field>(env: &Env, bytes: &mut &[u8]) -> Option<T> {
    let (here, rest) = bytes.split_at_checked(T::SIZE)?;
    *bytes = rest;
    T::read(env, here)
}

/// Defines a record of up to 768 bytes for both contracts, which each compile the same file with it. A field is a `u32`, `i32`, `u64`, `i64`, `u128`,
/// `i128`, `bool`, `Address`, `BytesN<…>` or another record. `to_state` and `from_state` turn the record into the bytes that travel and back.
#[macro_export]
macro_rules! record {
    ($($(#[$about:meta])* pub struct $name:ident {
        $($(#[$note:meta])* pub $field:ident: $type:ident $(<$size:tt>)?),* $(,)?
    })*) => {
        #[allow(unused_imports)]
        use $crate::fields::*;
        $(
            #[$crate::fields::stored]
            #[derive(Clone, Debug, PartialEq, Eq)]
            $(#[$about])*
            pub struct $name {
                $($(#[$note])* pub $field: $type $(<$size>)?),*
            }
            impl $crate::codec::Field for $name {
                const SIZE: usize = 0 $(+ <$type $(<$size>)? as $crate::codec::Field>::SIZE)*;
                fn write(&self, mut bytes: &mut [u8]) {
                    $($crate::codec::put(&self.$field, &mut bytes);)*
                }
                fn read(env: &$crate::fields::Env, mut bytes: &[u8]) -> Option<Self> {
                    Some(Self { $($field: $crate::codec::take(env, &mut bytes)?),* })
                }
            }
            const _: () = assert!(<$name as $crate::codec::Field>::SIZE <= 768, "a record has 768 bytes at most, which is what an action can carry");
            $crate::__state!($name $($field: $type $(<$size>)?),*);
        )*
    };
}
