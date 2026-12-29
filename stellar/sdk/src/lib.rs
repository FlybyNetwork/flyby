//! What a Stellar contract needs to run part of its state on a Flyby session.
//!
//! 1. Take a record out of your own storage and pass it to [`HubClient::delegate`].
//!    While it is away your contract has nothing to change, so nothing can clash.
//! 2. Implement [`App`] to put the record back when the session releases it.
//! 3. Optionally implement [`Check`] and hand over with [`HubClient::delegate_checked`]:
//!    then Stellar takes no commit that breaks your rules.
//! 4. Optionally implement [`Action`] to run code right after a commit.
//!
//! [`record!`] defines a record once for this contract and the one on the session.
#![no_std]

use soroban_sdk::{
    contractclient, contracttype,
    xdr::{FromXdr, ToXdr},
    Address, Bytes, BytesN, Env, Symbol,
};

#[doc(hidden)]
pub mod codec;
use codec::Field;

/// What the fields of a [`record!`] are made of here.
#[doc(hidden)]
pub mod fields {
    pub use soroban_sdk::{contracttype as stored, Address, Bytes, BytesN, Env};
}

/// The largest record that builds, and one byte more:
/// ```
/// flyby_stellar::record! { pub struct Full { pub bytes: BytesN<768> } }
/// ```
/// ```compile_fail
/// flyby_stellar::record! { pub struct Full { pub bytes: BytesN<769> } }
/// ```
#[doc(hidden)]
#[macro_export]
macro_rules! __state {
    ($name:ident $($field:ident: $type:ty),*) => {
        #[allow(dead_code)]
        impl $name {
            pub fn to_state(&self, env: &$crate::fields::Env) -> $crate::fields::Bytes {
                let mut bytes = [0; <Self as $crate::codec::Field>::SIZE];
                $crate::codec::Field::write(self, &mut bytes);
                $crate::fields::Bytes::from_array(env, &bytes)
            }
            /// None if a session committed something else.
            pub fn from_state(state: &$crate::fields::Bytes) -> Option<Self> {
                let mut bytes = [0; <Self as $crate::codec::Field>::SIZE];
                if state.len() as usize != bytes.len() {
                    return None;
                }
                state.copy_into_slice(&mut bytes);
                $crate::codec::Field::read(state.env(), &bytes)
            }
        }
    };
}

/// As `to_xdr` writes it, and zeros up to the length of the longer kind.
impl Field for Address {
    const SIZE: usize = 44;
    #[inline]
    fn write(&self, bytes: &mut [u8]) {
        let xdr = self.to_xdr(self.env());
        xdr.copy_into_slice(&mut bytes[..xdr.len() as usize]);
    }
    #[inline]
    fn read(env: &Env, bytes: &[u8]) -> Option<Self> {
        // `from_xdr` ends the call at anything else, which would also keep `rollback` from working.
        let end = match bytes {
            [0, 0, 0, 18, 0, 0, 0, 0, 0, 0, 0, 0, ..] => 44,
            [0, 0, 0, 18, 0, 0, 0, 1, ..] => 40,
            _ => return None,
        };
        Address::from_xdr(env, &Bytes::from_slice(env, &bytes[..end])).ok()
    }
}

impl<const N: usize> Field for BytesN<N> {
    const SIZE: usize = N;
    #[inline]
    fn write(&self, bytes: &mut [u8]) {
        bytes.copy_from_slice(&self.to_array());
    }
    #[inline]
    fn read(env: &Env, bytes: &[u8]) -> Option<Self> {
        Some(BytesN::from_array(env, bytes.try_into().ok()?))
    }
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Record {
    /// Unique per operator; tells this delegation apart from earlier ones of the same key.
    pub delegation: u64,
    pub operator: u32,
    /// The contract on the session engine that may change this record.
    pub engine_app: BytesN<32>,
    /// The number of the last commit received; numbers may be skipped.
    pub commits: u64,
    /// The last committed state.
    pub state: Bytes,
    /// Set once the app asks for its record back: the ledger from which it may
    /// take it without the operator.
    pub rollback_from: Option<u32>,
}

/// The parts of the hub an app calls. `app` is always the calling contract.
#[contractclient(name = "HubClient")]
pub trait Hub {
    /// Hands the record `key` to `operator`. `data` goes to the engine
    /// contract along with the state when the record arrives there.
    fn delegate(
        env: Env,
        app: Address,
        key: Bytes,
        state: Bytes,
        operator: u32,
        engine_app: BytesN<32>,
        data: Bytes,
    ) -> u64;

    /// The same, but each commit of this record has to pass [`Check`] until it is home.
    fn delegate_checked(
        env: Env,
        app: Address,
        key: Bytes,
        state: Bytes,
        operator: u32,
        engine_app: BytesN<32>,
        data: Bytes,
    ) -> u64;

    /// Asks the operator to release the record. Returns the ledger from which
    /// [`Hub::rollback`] works if it does not.
    fn request_undelegation(env: Env, app: Address, key: Bytes) -> u32;

    /// Takes the record back at its last committed state. Anything the session
    /// did after that commit is lost. Returns the state; [`App`] is not called.
    fn rollback(env: Env, app: Address, key: Bytes) -> Bytes;

    fn record(env: Env, app: Address, key: Bytes) -> Option<Record>;
}

/// Implemented by a contract that delegates records.
#[contractclient(name = "AppClient")]
pub trait App {
    /// The record is yours again. Check the hub called: `hub.require_auth()`.
    fn flyby_undelegate(env: Env, key: Bytes, state: Bytes);
}

/// Implemented by a contract that hands over records with [`Hub::delegate_checked`].
#[contractclient(name = "CheckClient")]
pub trait Check {
    /// Fails if a session may not turn `old`, the last state that Stellar took, into `new`.
    /// Then nothing of that commit counts. States in between may have been skipped, and one
    /// that stays the same is not asked about. Stellar lets no contract call the hub from here.
    fn flyby_check(env: Env, key: Bytes, old: Bytes, new: Bytes);
}

/// Implemented by a contract that runs code after a commit.
#[contractclient(name = "ActionClient")]
pub trait Action {
    /// `app` is the contract whose session asked for this. Check the hub
    /// called (`hub.require_auth()`) and that you trust `app`.
    fn flyby_action(env: Env, app: Address, data: Bytes);
}

/// The part of the price guard in `stellar/guard` that a contract asks.
#[contractclient(name = "GuardClient")]
pub trait Guard {
    fn median(env: Env, asset: Symbol) -> i128;
}

/// What the asset costs in dollars now, with 14 decimals, by oracles that
/// the session's operator has no say in. None if too few of them answer or
/// agree. Whoever sends the transaction can bring that about, so never take it
/// for a price that fits.
pub fn guard_price(env: &Env, guard: &Address, asset: &Symbol) -> Option<i128> {
    GuardClient::new(env, guard).try_median(asset).ok()?.ok()
}

/// Whether a price of a session's feed, with 8 decimals, is off the guard's by
/// no more than a `part`th of that.
pub fn is_near(price: u64, guard: i128, part: i128) -> bool {
    (i128::from(price) * 1_000_000 - guard).abs() <= guard / part
}

#[cfg(test)]
mod test;
