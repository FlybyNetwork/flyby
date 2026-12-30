//! What a Thruput contract needs to run a Stellar contract's records.
//!
//! Implement [`FlybyApp`] to take records in, and call the port through
//! [`FlybyPortClient`] to commit them to Stellar or send them home.
//! A contract that uses neither still runs on a session unchanged; its state
//! simply lives and ends there.
//!
//! [`record!`] defines a record once for this contract and the one on Stellar.
#![cfg_attr(not(feature = "dev"), no_std)]

extern crate alloc;

use alloc::vec::Vec;
use core::marker::PhantomData;
use thruput_sdk::crypto::sha256;
use thruput_sdk::storage::{Balance, Deletable, Keypath};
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
    ($name:ident $($field:ident: $type:ty),*) => {
        #[allow(dead_code)]
        impl $name {
            pub fn to_state(&self) -> $crate::State {
                let mut bytes = [0; <Self as $crate::codec::Field>::SIZE];
                $crate::codec::Field::write(self, &mut bytes);
                bytes.as_slice().try_into().ok().unwrap()
            }
            /// None if the bytes are something else.
            pub fn from_state(state: &$crate::State) -> Option<Self> {
                Self::from_state_bytes(state.as_slice())
            }
            /// The same for bytes of any other type, such as the `state` of a `CommitEvent` in a test.
            pub fn from_state_bytes(bytes: &[u8]) -> Option<Self> {
                if bytes.len() != <Self as $crate::codec::Field>::SIZE {
                    return None;
                }
                $crate::codec::Field::read(&(), bytes)
            }
        }
        // `for<'a>` has the compiler look at the bounds only where `Sums` asks, so other records are fine without them.
        impl $crate::Summed for $name
        where
            $(for<'a> $type: $crate::Number),*
        {
            fn sums(&self, mut each: impl FnMut(i128)) {
                $(each($crate::Number::sum(&self.$field));)*
            }
            fn of(mut next: impl FnMut() -> i128) -> Self {
                Self { $($field: $crate::Number::of(next())),* }
            }
        }
    };
}

#[doc(hidden)]
#[diagnostic::on_unimplemented(message = "`Sums` holds a `u32` or a `u64`, and not a `{Self}`")]
pub trait Number {
    fn sum(&self) -> i128;
    fn of(sum: i128) -> Self;
}

macro_rules! sums {
    ($($number:ty)*) => {$(
        impl Number for $number {
            fn sum(&self) -> i128 {
                *self as i128
            }
            // Calls in one block can't see each other pass the limit, and a record that can't be read could never go home.
            fn of(sum: i128) -> Self {
                sum.try_into().unwrap_or(Self::MAX)
            }
        }
    )*};
}
sums!(u32 u64);

#[doc(hidden)]
pub trait Summed {
    fn sums(&self, each: impl FnMut(i128));
    fn of(next: impl FnMut() -> i128) -> Self;
}

/// A record of numbers that are only added to, in a `Map<_, Node<Sums<_>>>`. Any number of calls that add fit in one block.
#[derive(Debug)]
pub struct Sums<T> {
    at: Keypath,
    of: PhantomData<fn() -> T>,
}

impl<T> From<Keypath> for Sums<T> {
    fn from(at: Keypath) -> Self {
        Self {
            at,
            of: PhantomData,
        }
    }
}

impl<T: Summed> Sums<T> {
    /// Zeros if nothing was added. A number that has passed its type's limit stays there.
    pub fn get(&self) -> T {
        let mut n = 0u32..;
        T::of(|| Balance::from(self.at.child(&n.next().unwrap())).get())
    }

    /// Adds what `rule` makes of zeros. So the rule can add, but not read the record, or take away.
    pub fn add(&mut self, rule: impl FnOnce(&mut T)) {
        let mut more = T::of(|| 0);
        rule(&mut more);
        let mut n = 0u32..;
        more.sums(|sum| Balance::from(self.at.child(&n.next().unwrap())).increase(sum));
    }
}

impl<T: Summed> Deletable for Sums<T> {
    fn delete_internal(&mut self, exclusive: bool) {
        let mut n = 0u32..;
        T::of(|| {
            Balance::from(self.at.child(&n.next().unwrap())).delete_internal(exclusive);
            0
        });
    }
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

    /// The account that stands for this address in a session. Nobody has a key to it. What `FlybyToken::hold_for` says for it
    /// can only be paid to the address itself, on Stellar. The hub's `leave_to` makes the same one.
    pub fn stand_in(&self) -> ContractAddress {
        let mut named = [0; 60];
        named[..16].copy_from_slice(b"flyby_stellar_v1");
        let address = self.to_stellar();
        let end = 16 + address.len();
        named[16..end].copy_from_slice(address.as_slice());
        ContractAddress::from(*crypto::sha256(&named[..end]))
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

/// `holder` now has `amount` of this token for `player` under `id`.
#[derive(Event, Clone, Debug)]
pub struct HoldEvent {
    #[topic]
    pub holder: ContractAddress,
    #[topic]
    pub player: ContractAddress,
    pub id: u64,
    pub amount: i128,
}

/// All that `holder` said under `id` before this counts `times` as much.
#[derive(Event, Clone, Debug)]
pub struct HoldTimesEvent {
    #[topic]
    pub holder: ContractAddress,
    pub id: u64,
    pub times: u32,
}

/// What a session's token adds to the standard one.
#[contract(emits(ExitEvent, HoldEvent, HoldTimesEvent))]
pub trait FlybyToken {
    /// Destroys the caller's tokens here and pays them out on Stellar.
    #[contract(effect = "stateChanging")]
    fn exit(&mut self, to: &StellarAddress, amount: i128);

    /// The same for a contract that pays somebody else, such as the seller of an auction. Until Stellar has paid it, it counts for `to`,
    /// who can take it out even if the operator goes silent. With `exit` it would count for the contract, which has no key.
    /// The events name `to.stand_in()` as the player. End what `hold_for` said of it in the same call.
    #[contract(effect = "stateChanging")]
    fn pay_out(&mut self, to: &StellarAddress, amount: i128);

    /// Says that the calling contract has `amount` of this token for `player`, in place of what it last said of them under
    /// `id`. That is the contract's own number: of a bet or a lot, or always 0 if it counts all of a player's money together.
    /// An amount of 0 ends it. Whoever staked something that is still open has their stake. If the operator goes
    /// silent, that much counts for the player on Stellar, up to what the contract has. Without a word it stays the
    /// contract's, and nobody can take it out. Call it wherever that changes, in the same call, and let a failure undo that.
    #[contract(effect = "stateChanging")]
    fn hold_for(&mut self, id: u64, player: &ContractAddress, amount: i128);

    /// Has all that the calling contract said under `id` so far count `times` as much, for every player: 0 for a bet that
    /// lost, which is final, or what a bet pays that won. For contracts that keep no list of their players. A later `times`
    /// takes the place of this one, and what `hold_for` says later counts once.
    #[contract(effect = "stateChanging")]
    fn hold_times(&mut self, id: u64, times: u32);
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

/// A price posted by its keeper up to ten times a second. A block sees the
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

/// How long the session was away, in nanoseconds, if a timer that looks far more often than `away_ms` last did so at `last`.
/// Nobody could call anything then, so no time limit may run on.
pub fn away_since(last: TimePoint, away_ms: u64) -> Option<u64> {
    let gap = (*get_block_timepoint()).saturating_sub(*last);
    (gap > away_ms * 1_000_000).then_some(gap)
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
    /// A sealed request takes one to four hashes.
    BadSeal = 6,
    /// The operator's part has to be out first.
    NotAnswered = 7,
    /// It does not fit the hash, was opened already, or the request takes the other kind of second part.
    WrongSecret = 8,
    /// None of the validators signed it, or it closed too early.
    WrongLedger = 9,
}

/// The Stellar network that a session goes by, and whose word it takes for a ledger.
#[contract_type]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Validators {
    /// The hash of the network's name.
    pub network: [u8; 32],
    pub keys: Vec<[u8; 32]>,
}

/// What one of Stellar's validators proposed for a ledger, and signed.
#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Ledger {
    pub transactions: [u8; 32],
    /// In seconds and in milliseconds, as both are signed.
    pub closed: u64,
    pub closed_ms: u64,
    pub validator: [u8; 32],
    pub signature: [u8; 64],
}

/// A request whose number the operator's part alone does not give.
#[contract_type]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Sealed {
    /// What the request is for, as the app says it. The operator's proof covers it.
    pub terms: [u8; 32],
    /// Of the secrets that open it. None if a ledger does.
    pub hashes: Vec<[u8; 32]>,
    pub secrets: Vec<Option<[u8; 32]>>,
    pub answer: Option<Answer>,
}

/// The most secrets that one number takes.
pub const MOST_SECRETS: usize = 4;

impl Sealed {
    /// The number, once the operator's part and every secret are there. One that a ledger opens has none here.
    pub fn number(&self) -> Option<[u8; 32]> {
        let secrets: Vec<_> = self.secrets.iter().copied().collect::<Option<_>>()?;
        let part = self.answer?.value;
        (!secrets.is_empty()).then(|| opened(&part, &secrets))
    }
}

/// The number that the operator's part and the users' secrets give.
pub fn opened(part: &[u8; 32], secrets: &[[u8; 32]]) -> [u8; 32] {
    let mut bytes = [0; 48 + 32 * MOST_SECRETS];
    bytes[..16].copy_from_slice(b"flyby_random/end");
    bytes[16..48].copy_from_slice(part);
    for (at, secret) in bytes[48..].chunks_exact_mut(32).zip(secrets) {
        at.copy_from_slice(secret);
    }
    *sha256(&bytes[..48 + 32 * secrets.len()])
}

/// The operator's part.
#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Answer {
    pub value: [u8; 32],
    /// In Unix time, in milliseconds.
    pub at: u64,
}

/// Follows the `RandomRequestEvent` of a sealed request. The seed there is the hash of these.
#[derive(Event, Clone, Debug)]
pub struct RandomSealEvent {
    #[topic]
    pub app: ContractAddress,
    pub tag: u64,
    pub count: u64,
    pub terms: [u8; 32],
    pub hashes: Vec<[u8; 32]>,
}

#[derive(Event, Clone, Debug)]
pub struct RandomOpenEvent {
    #[topic]
    pub app: ContractAddress,
    pub tag: u64,
    pub count: u64,
    /// Which of the hashes this is for.
    pub place: u32,
    pub secret: [u8; 32],
    /// The number, with the last of the secrets.
    pub value: Option<[u8; 32]>,
}

#[derive(Event, Clone, Debug)]
pub struct RandomLedgerEvent {
    #[topic]
    pub app: ContractAddress,
    pub tag: u64,
    pub count: u64,
    pub ledger: Ledger,
    pub value: [u8; 32],
}

/// The app gave up a sealed request before it had a number.
#[derive(Event, Clone, Debug)]
pub struct RandomTakenEvent {
    #[topic]
    pub app: ContractAddress,
    pub tag: u64,
    pub count: u64,
    pub sealed: Sealed,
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
///
/// For money, use a sealed request: the operator answers before it can know the number.
#[contract(
    throws = RandomError,
    emits(
        RandomRequestEvent, RandomEvent, RandomSealEvent, RandomOpenEvent, RandomLedgerEvent, RandomTakenEvent
    )
)]
pub trait FlybyRandom {
    #[contract(effect = "stateChanging")]
    fn initialize(&mut self, key: [u8; 32], stellar: &Validators);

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

    /// Whose word this contract takes for a ledger.
    #[contract(effect = "readOnly")]
    fn validators(&self) -> Validators;

    /// Asks for a number that takes a secret of each of one to four users too. They send only the
    /// SHA-256 of theirs now, and `open` it once the operator has answered. Put all that the number
    /// decides about into `terms`, as a hash: the operator's proof then shows that it took this bet.
    #[contract(effect = "stateChanging")]
    fn request_sealed(&mut self, tag: u64, terms: [u8; 32], hashes: &Vec<[u8; 32]>);

    /// Asks for a number that takes a Stellar ledger too, which closes after the operator has answered.
    /// For a number that many users share, where the last to open would have a choice.
    #[contract(effect = "stateChanging")]
    fn request_ledger(&mut self, tag: u64, terms: [u8; 32]);

    /// Adds a user's secret. Anyone who has it may. The last one gives the app its number.
    #[contract(effect = "stateChanging")]
    fn open(&mut self, app: &ContractAddress, tag: u64, place: u32, secret: [u8; 32]);

    /// Adds a user's secret without a call to the app, so that no app can keep it out. `open` with one of them
    /// gives the app its number then.
    #[contract(effect = "stateChanging")]
    fn put(&mut self, app: &ContractAddress, tag: u64, place: u32, secret: [u8; 32]);

    /// Adds the ledger that a request waits for: the only one that closes from one to six seconds after the operator's part. Anyone may.
    #[contract(effect = "stateChanging")]
    fn bring(&mut self, app: &ContractAddress, tag: u64, ledger: &Ledger);

    /// Gives up the caller's sealed request, and says how far it was. Before the answer nobody can
    /// know the number. After it, count the time that users have to open from `answer.at`.
    #[contract(effect = "stateChanging")]
    fn take_back(&mut self, tag: u64) -> Sealed;

    #[contract(effect = "readOnly")]
    fn sealed(&self, app: &ContractAddress, tag: u64) -> Option<Sealed>;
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
        let read = Every::from_state_bytes;
        assert_eq!(Every::from_state(&every.to_state()), read(&BYTES));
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

/// A price as it came, with all that was known of the market then.
#[cfg(feature = "moments")]
#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Moment {
    pub quote: Quote,
    /// Of its second, up to it.
    pub low: u64,
    pub high: u64,
    /// Whether the markets it was made from were unusually far apart.
    pub apart: bool,
    /// When the oldest offer that it was made from was seen, in nanoseconds: never later than it came.
    pub seen: u64,
}

/// What a feed still knows of its last few thousand prices.
#[cfg(feature = "moments")]
#[contract]
pub trait FlybyMoments {
    /// As `push`, for a price of markets that are unusually far apart.
    fn push_apart(&mut self, price: u64, seen: u64, until: u64);

    /// The first price that came at `at` or later, in nanoseconds. None if none did yet, or if `at` is before all that are kept.
    #[contract(effect = "readOnly")]
    fn first(&self, at: u64) -> Option<Moment>;

    /// The first price that was seen at `at` or later, so nothing in it is older than that. None as for `first`.
    #[contract(effect = "readOnly")]
    fn seen_since(&self, at: u64) -> Option<Moment>;
}
