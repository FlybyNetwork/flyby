//! What a Thruput contract needs to run a Stellar contract's records.
//!
//! Implement [`FlybyApp`] to take records in, and call the port through
//! [`FlybyPortClient`] to commit them to Stellar or send them home.
//! A contract that uses neither still runs on a session unchanged; its state
//! simply lives and ends there.
//!
//! [`record!`] defines a record once for this contract and the one on Stellar.
#![cfg_attr(not(feature = "dev"), no_std)]

use thruput_sdk::types::BytesM;
use thruput_sdk::*;

#[doc(hidden)]
pub mod codec;
use codec::Field;

/// What the fields of a [`record!`] are made of here.
#[doc(hidden)]
pub mod fields {
    pub use crate::StellarAddress as Address;
    pub use thruput_sdk::contract_type as stored;
    pub type BytesN<const N: usize> = [u8; N];
    pub type Env = ();
}

#[doc(hidden)]
#[macro_export]
macro_rules! __state {
    ($name:ident) => {
        #[allow(dead_code)]
        impl $name {
            pub fn to_state(&self) -> $crate::State {
                let mut bytes = [0; <Self as $crate::codec::Field>::SIZE];
                $crate::codec::Field::write(self, &mut bytes);
                bytes.as_slice().try_into().ok().unwrap()
            }
            /// None if the bytes are something else.
            pub fn from_state(state: &$crate::State) -> Option<Self> {
                let bytes = state.as_slice();
                if bytes.len() != <Self as $crate::codec::Field>::SIZE {
                    return None;
                }
                $crate::codec::Field::read(&(), bytes)
            }
        }
    };
}

/// As Stellar's `to_xdr` writes it, and zeros up to the length of the longer kind.
impl Field for StellarAddress {
    const SIZE: usize = 44;
    fn write(&self, bytes: &mut [u8]) {
        let xdr = self.to_stellar();
        bytes[..xdr.as_slice().len()].copy_from_slice(xdr.as_slice());
    }
    fn read(_: &(), bytes: &[u8]) -> Option<Self> {
        Self::from_stellar(bytes).or_else(|| Self::from_stellar(&bytes[..40]))
    }
}

impl<const N: usize> Field for [u8; N] {
    const SIZE: usize = N;
    fn write(&self, bytes: &mut [u8]) {
        bytes.copy_from_slice(self);
    }
    fn read(_: &(), bytes: &[u8]) -> Option<Self> {
        bytes.try_into().ok()
    }
}

/// Sizes match the limits of the hub on Stellar.
pub type Key = BytesM<128>;
pub type State = BytesM<4096>;
pub type Data = BytesM<768>;
/// An event holds 1 KB, so longer states go out in parts.
pub type StatePart = BytesM<PART>;
pub const PART: u32 = 768;

#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StellarAddress {
    /// A `G…` address.
    Account([u8; 32]) = 0,
    /// A `C…` address.
    Contract([u8; 32]) = 1,
}

/// What Stellar's `to_xdr` puts before the 32 bytes of each kind of address.
const ACCOUNT: [u8; 12] = [0, 0, 0, 18, 0, 0, 0, 0, 0, 0, 0, 0];
const CONTRACT: [u8; 8] = [0, 0, 0, 18, 0, 0, 0, 1];

impl StellarAddress {
    /// Reads an address that a Stellar contract put in a key, state or data with `to_xdr`.
    pub fn from_stellar(bytes: &[u8]) -> Option<Self> {
        let is = |start: &[u8]| bytes.strip_prefix(start)?.try_into().ok();
        is(&ACCOUNT)
            .map(Self::Account)
            .or_else(|| is(&CONTRACT).map(Self::Contract))
    }

    /// The same bytes, for a Stellar contract to read with `Address::from_xdr`.
    pub fn to_stellar(&self) -> BytesM<44> {
        let (start, id): (&[u8], _) = match self {
            Self::Account(id) => (&ACCOUNT, id),
            Self::Contract(id) => (&CONTRACT, id),
        };
        let end = start.len() + 32;
        let mut bytes = [0; 44];
        bytes[..start.len()].copy_from_slice(start);
        bytes[start.len()..end].copy_from_slice(id);
        bytes[..end].try_into().ok().unwrap()
    }
}

#[contract_type]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Delegation {
    pub engine_app: ContractAddress,
    pub app: StellarAddress,
    pub key: Key,
    pub commits: u64,
}

#[contract_exception]
pub enum PortError {
    AlreadyInitialized = 1,
    NotOperator = 2,
    /// Arrivals from Stellar are taken once each, in order unless deferred.
    WrongArrival = 3,
    NotYourRecord = 4,
    UnknownToken = 5,
}

/// The next part of a long state. The commit event that follows has the last.
#[derive(Event, Clone, Debug)]
pub struct StateEvent {
    #[topic]
    pub delegation: u64,
    pub part: StatePart,
}

/// New state for a record on Stellar. Commits and actions of one app made in
/// one transaction reach Stellar together if they fit in one there. A commit
/// Stellar has not taken yet may be skipped once there is a newer one.
#[derive(Event, Clone, Debug)]
pub struct CommitEvent {
    #[topic]
    pub delegation: u64,
    pub app: StellarAddress,
    pub key: Key,
    pub number: u64,
    /// All of the state, or its last part.
    pub state: StatePart,
    pub release: bool,
}

/// A call to make on Stellar with the commit made in the same transaction, or later if Stellar refused the two as one.
/// It may also never run: https://flyby.network/docs/commits/#dropped says when. Keep nothing only in an action.
#[derive(Event, Clone, Debug)]
pub struct ActionEvent {
    #[topic]
    pub delegation: u64,
    pub app: StellarAddress,
    pub contract: StellarAddress,
    pub data: Data,
}

/// A record came from Stellar, or was sent straight back if `engine_app` is the port.
/// Lets anyone compare it with what the hub on Stellar says.
#[derive(Event, Clone, Debug)]
pub struct ReceiveEvent {
    #[topic]
    pub arrival: u64,
    pub engine_app: ContractAddress,
    pub app: StellarAddress,
    pub key: Key,
    /// SHA-256 of the state, then of the data.
    pub state: [u8; 32],
    pub data: [u8; 32],
}

/// A deposit came from Stellar.
#[derive(Event, Clone, Debug)]
pub struct CreditEvent {
    #[topic]
    pub arrival: u64,
    pub stellar: StellarAddress,
    pub token: ContractAddress,
    pub player: ContractAddress,
    pub amount: i128,
}

/// The session's side of the hub on Stellar.
#[contract(throws = PortError, emits(StateEvent, CommitEvent, ActionEvent, ReceiveEvent, CreditEvent))]
pub trait FlybyPort {
    #[contract(effect = "stateChanging")]
    fn initialize(&mut self, operator: &ContractAddress);

    #[contract(effect = "readOnly")]
    fn operator(&self) -> ContractAddress;

    /// The arrival from Stellar the port expects next.
    #[contract(effect = "readOnly")]
    fn next_arrival(&self) -> u64;

    #[contract(effect = "readOnly")]
    fn delegation(&self, delegation: u64) -> Option<Delegation>;

    /// The session's token for a token on Stellar.
    #[contract(effect = "readOnly")]
    fn token(&self, stellar: &StellarAddress) -> Option<ContractAddress>;

    // For apps

    /// Sends new state to Stellar and keeps the record here.
    #[contract(effect = "stateChanging")]
    fn commit(&mut self, delegation: u64, state: State);

    /// Sends the final state to Stellar and gives the record back there.
    #[contract(effect = "stateChanging")]
    fn release(&mut self, delegation: u64, state: State);

    /// Asks for `flyby_action` to be called on a Stellar contract after a
    /// commit of the same record, made in this same transaction. Call it before a `release`.
    #[contract(effect = "stateChanging")]
    fn act(&mut self, delegation: u64, contract: &StellarAddress, data: Data);

    // For the operator

    #[contract(effect = "stateChanging")]
    fn add_token(&mut self, stellar: &StellarAddress, token: &ContractAddress);

    /// Lets the arrivals after this one go first. The record is still to be
    /// received or refused.
    #[contract(effect = "stateChanging")]
    fn defer(&mut self, arrival: u64);

    /// Brings a delegated record in and hands it to its app.
    #[contract(effect = "stateChanging")]
    fn receive(
        &mut self,
        arrival: u64,
        engine_app: &ContractAddress,
        app: &StellarAddress,
        key: Key,
        state: State,
        data: Data,
    );

    /// Sends a record straight back unchanged, for one whose app will not take it.
    #[contract(effect = "stateChanging")]
    fn refuse(&mut self, arrival: u64, app: &StellarAddress, key: Key, state: State);

    /// Brings a token deposit in.
    #[contract(effect = "stateChanging")]
    fn credit(
        &mut self,
        arrival: u64,
        stellar: &StellarAddress,
        player: &ContractAddress,
        amount: i128,
    );
}

/// Implemented by a contract that runs delegated records.
#[contract]
pub trait FlybyApp {
    /// A record arrived. Check the caller is the port and that `app` is your
    /// own contract on Stellar: anyone can delegate a record to any contract.
    /// The port cannot be called from here.
    #[contract(effect = "stateChanging")]
    fn flyby_receive(
        &mut self,
        delegation: u64,
        app: &StellarAddress,
        key: Key,
        state: State,
        data: Data,
    );

    /// Stellar asked for the record back: call the port's `release`. Check
    /// the caller is the port's operator.
    #[contract(effect = "stateChanging")]
    fn flyby_release(&mut self, delegation: u64);
}

/// Tokens to pay out on Stellar. `total` is everything `player` ever sent to
/// `to`, this exit included.
#[derive(Event, Clone, Debug)]
pub struct ExitEvent {
    #[topic]
    pub player: ContractAddress,
    pub to: StellarAddress,
    pub amount: i128,
    pub total: i128,
}

/// What a session's token adds to the standard one.
#[contract(emits(ExitEvent))]
pub trait FlybyToken {
    /// Destroys the caller's tokens here and pays them out on Stellar.
    #[contract(effect = "stateChanging")]
    fn exit(&mut self, to: &StellarAddress, amount: i128);
}

/// Prices carry eight decimal places.
#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Quote {
    pub price: u64,
    pub at: TimePoint,
    /// The second in which the unbroken run of prices began.
    pub since: u64,
    /// Average size of a five-second move, over about the last 32 seconds.
    pub fast: u64,
    /// The same over about the last 256 seconds.
    pub slow: u64,
}

#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Range {
    pub low: u64,
    pub high: u64,
    /// Every second asked for has a price.
    pub complete: bool,
}

#[contract_exception]
pub enum FeedError {
    AlreadyInitialized = 1,
    NotKeeper = 2,
    BadPrice = 3,
    TooLate = 4,
}

#[derive(Event, Clone, Debug)]
pub struct PriceEvent {
    pub price: u64,
    pub at: TimePoint,
}

/// A price posted by its keeper as often as every block. A block sees the
/// price of the block before it.
#[contract(throws = FeedError, emits(PriceEvent))]
pub trait FlybyFeed {
    #[contract(effect = "stateChanging")]
    fn initialize(&mut self, keeper: &ContractAddress);

    /// A price its keeper saw at `seen`, in nanoseconds. Refused after `until`,
    /// or once a newer one was taken: calls held up together land in any order.
    #[contract(effect = "stateChanging")]
    fn push(&mut self, price: u64, seen: u64, until: u64);

    #[contract(effect = "readOnly")]
    fn quote(&self) -> Option<Quote>;

    /// Lowest and highest price over `seconds` seconds from the Unix second
    /// `from`, or none if no price was posted in them. Goes back a week.
    #[contract(effect = "readOnly")]
    fn range(&self, from: u64, seconds: u32) -> Option<Range>;
}

#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Task {
    pub every_ms: u32,
    /// Ticks still to come.
    pub left: u32,
    /// When the next tick may run.
    pub due: TimePoint,
}

#[contract_exception]
pub enum TaskError {
    /// Tasks repeat every 50 ms at most.
    TooOften = 1,
    NoTask = 2,
    NotDue = 3,
}

/// A task as it now stands; none once it has ended.
#[derive(Event, Clone, Debug)]
pub struct TaskEvent {
    #[topic]
    pub app: ContractAddress,
    pub tag: u64,
    pub task: Option<Task>,
}

/// Calls contracts back on a timer. The operator runs ticks as they fall due,
/// and gives up on a task whose ticks keep failing.
#[contract(throws = TaskError, emits(TaskEvent))]
pub trait FlybyTasks {
    /// Asks for `flyby_tick` on the calling contract every `every_ms`
    /// milliseconds, `times` times. Replaces the caller's task with this tag.
    #[contract(effect = "stateChanging")]
    fn schedule(&mut self, tag: u64, every_ms: u32, times: u32);

    #[contract(effect = "stateChanging")]
    fn cancel(&mut self, tag: u64);

    #[contract(effect = "readOnly")]
    fn task(&self, app: &ContractAddress, tag: u64) -> Option<Task>;

    /// Runs one tick that is due. Anyone may.
    #[contract(effect = "stateChanging")]
    fn run(&mut self, app: &ContractAddress, tag: u64);
}

/// Implemented by a contract that schedules tasks.
#[contract]
pub trait FlybyTick {
    /// Check the caller is the tasks contract. Return false to end the task;
    /// the tasks contract cannot be called from here.
    #[contract(effect = "stateChanging")]
    fn flyby_tick(&mut self, tag: u64) -> bool;
}

/// Shows that a random value is the only one its request can have.
#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Proof {
    /// The request's own point times the secret key.
    pub point: [u8; 32],
    pub challenge: [u8; 16],
    pub response: [u8; 32],
}

#[contract_exception]
pub enum RandomError {
    AlreadyInitialized = 1,
    AlreadyAsked = 2,
    NoRequest = 3,
    /// Made with another key, or for another request.
    WrongProof = 4,
    /// With zeros for a key, every value would be the same.
    WrongKey = 5,
}

#[derive(Event, Clone, Debug)]
pub struct RandomRequestEvent {
    #[topic]
    pub app: ContractAddress,
    pub tag: u64,
    /// How often the app has asked with this tag.
    pub count: u64,
    pub seed: [u8; 32],
    /// The operator's public key, the same for the whole session.
    pub key: [u8; 32],
}

#[derive(Event, Clone, Debug)]
pub struct RandomEvent {
    #[topic]
    pub app: ContractAddress,
    pub tag: u64,
    pub count: u64,
    pub proof: Proof,
    pub value: [u8; 32],
}

/// Random values that nobody can pick. Each follows from the operator's key, fixed when
/// the session began, and from the request: the app, the tag, how often it was asked and
/// the seed. The operator has to prove it, and can only refuse to, which leaves the request
/// visibly open. It does know its own key, so it can tell the values of seeds it knows:
/// take the seed from your user, and do not let the operator play for money. Use a tag
/// that only this user can ask with, and use it again: the operator could ask with a
/// shared one until the count suits it.
#[contract(throws = RandomError, emits(RandomRequestEvent, RandomEvent))]
pub trait FlybyRandom {
    #[contract(effect = "stateChanging")]
    fn initialize(&mut self, key: [u8; 32]);

    #[contract(effect = "readOnly")]
    fn key(&self) -> [u8; 32];

    /// Asks for `flyby_random` on the calling contract, a block or two from now.
    /// Take `seed` from your user: without one, the operator can tell the value early.
    /// Give each user a `tag` of their own, such as the delegation.
    #[contract(effect = "stateChanging")]
    fn request(&mut self, tag: u64, seed: [u8; 32]);

    /// Answers a request. Anyone with the proof may.
    #[contract(effect = "stateChanging")]
    fn fulfil(&mut self, app: &ContractAddress, tag: u64, proof: &Proof);
}

/// Implemented by a contract that asks for random values.
#[contract]
pub trait FlybyRandomApp {
    /// Check the caller is the random contract.
    #[contract(effect = "stateChanging")]
    fn flyby_random(&mut self, tag: u64, value: [u8; 32]);
}

/// A key that acts for a Stellar account in one app.
#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Pass {
    /// The account's public key.
    pub account: [u8; 32],
    /// When its owner signed, and when the key stops, in Unix time.
    pub issued: u64,
    pub ends: u64,
}

#[contract_exception]
pub enum KeysError {
    AlreadyInitialized = 1,
    /// Signed too long ago or in the future, or for more than 30 days.
    BadTime = 2,
    /// The account did not sign this.
    BadSignature = 3,
    /// The account signed something newer for this app.
    Replaced = 4,
    NoPass = 5,
}

/// A key started or stopped acting for an account; `ends` is zero if it stopped.
#[derive(Event, Clone, Debug)]
pub struct PassEvent {
    #[topic]
    pub app: ContractAddress,
    #[topic]
    pub key: ContractAddress,
    pub account: [u8; 32],
    pub ends: u64,
}

/// Lets a key in a page act for a Stellar account in one app, until a time the
/// account's owner signed. They sign a message their wallet shows them, not a
/// transaction, so it costs nothing and puts nothing on Stellar.
///
/// An account has one key at a time in each app: a new one ends the last.
#[contract(throws = KeysError, emits(PassEvent))]
pub trait FlybyKeys {
    /// `place` tells this session from every other in what people sign.
    #[contract(effect = "stateChanging")]
    fn initialize(&mut self, place: types::BytesM<128>);

    #[contract(effect = "readOnly")]
    fn place(&self) -> types::BytesM<128>;

    /// Called by the key itself, so that nobody can make your key act for them.
    #[contract(effect = "stateChanging")]
    fn allow(&mut self, app: &ContractAddress, pass: &Pass, signature: [u8; 64]);

    /// The calling key stops acting for its account.
    #[contract(effect = "stateChanging")]
    fn leave(&mut self, app: &ContractAddress);

    /// Whom `key` acts for in `app` right now. A contract asks this about its caller.
    #[contract(effect = "readOnly")]
    fn account(&self, app: &ContractAddress, key: &ContractAddress) -> Option<StellarAddress>;
}

#[cfg(test)]
#[path = "../../../stellar/sdk/src/every.rs"]
mod every;

#[cfg(test)]
mod tests {
    use super::*;

    use crate::every::{BYTES, Every, Inner};

    #[test]
    fn a_record_is_the_same_bytes_as_on_stellar() {
        let every = Every {
            a: 1,
            b: -2,
            c: 3,
            d: -4,
            e: 5,
            f: -6,
            g: true,
            account: StellarAddress::Account([7; 32]),
            contract: StellarAddress::Contract([8; 32]),
            h: [9; 3],
            inner: Inner { last: 10 },
        };
        assert_eq!(every.to_state().as_slice(), BYTES);
        let read = |bytes: &[u8]| Every::from_state(&bytes.try_into().unwrap());
        assert_eq!(read(&BYTES), Some(every));
        assert_eq!(read(&BYTES[1..]), None);
        for (at, wrong) in [(56, 2), (60, 1), (108, 9)] {
            let mut bytes = BYTES;
            bytes[at] = wrong;
            assert_eq!(read(&bytes), None);
        }
    }

    #[test]
    fn stellar_addresses_read_as_stellar_writes_them() {
        let account = [&[0, 0, 0, 18][..], &[0; 8], &[1; 32]].concat();
        let contract = [&[0, 0, 0, 18, 0, 0, 0, 1][..], &[2; 32]].concat();
        for (bytes, address) in [
            (account, StellarAddress::Account([1; 32])),
            (contract, StellarAddress::Contract([2; 32])),
        ] {
            assert_eq!(StellarAddress::from_stellar(&bytes), Some(address));
            assert_eq!(address.to_stellar().as_slice(), bytes);
            assert_eq!(StellarAddress::from_stellar(&bytes[1..]), None);
            assert_eq!(StellarAddress::from_stellar(&bytes[..39]), None);
        }
    }
}
