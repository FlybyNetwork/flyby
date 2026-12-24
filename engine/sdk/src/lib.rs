//! What a Thruput contract needs to run a Stellar contract's records.
//!
//! Implement [`FlybyApp`] to take records in, and call the port through
//! [`FlybyPortClient`] to commit them to Stellar or send them home.
//! A contract that uses neither still runs on a session unchanged; its state
//! simply lives and ends there.
#![cfg_attr(not(feature = "dev"), no_std)]

use thruput_sdk::types::BytesM;
use thruput_sdk::*;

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
/// It may also never run: the README says when. Keep nothing only in an action.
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
    /// commit made in this same transaction. Call it before a `release`.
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

    #[contract(effect = "stateChanging")]
    fn push(&mut self, price: u64);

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

/// The operator's secret that a random value will be made from, known at
/// request time only by its hash.
#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Round {
    pub number: u64,
    /// SHA-256 of the round's secret.
    pub commitment: [u8; 32],
}

#[contract_exception]
pub enum RandomError {
    AlreadyInitialized = 1,
    NotOperator = 2,
    AlreadyAsked = 3,
    NoRequest = 4,
    /// The round still takes requests, so its secret must stay hidden.
    RoundOpen = 5,
    WrongSecret = 6,
    /// Rounds open one by one.
    WrongRound = 7,
}

#[derive(Event, Clone, Debug)]
pub struct RandomRequestEvent {
    #[topic]
    pub app: ContractAddress,
    pub tag: u64,
    pub seed: [u8; 32],
    pub round: Round,
}

#[derive(Event, Clone, Debug)]
pub struct RandomEvent {
    #[topic]
    pub app: ContractAddress,
    pub tag: u64,
    pub round: u64,
    pub secret: [u8; 32],
    pub value: [u8; 32],
}

/// Random values anyone can check. With a seed from a user, nobody knows one before
/// it is asked for. A dishonest operator could hold the call back and swap its secret
/// to pick the value, or refuse to reveal it, which leaves the request visibly open.
/// Others can work a value out just before it is delivered: close bets first.
/// Do not stake real money on them with an operator you do not trust.
#[contract(throws = RandomError, emits(RandomRequestEvent, RandomEvent))]
pub trait FlybyRandom {
    #[contract(effect = "stateChanging")]
    fn initialize(&mut self, operator: &ContractAddress, commitment: [u8; 32]);

    #[contract(effect = "readOnly")]
    fn round(&self) -> Round;

    /// Asks for `flyby_random` on the calling contract, a few blocks from now.
    /// Take `seed` from your user: without one, the operator can tell the value early.
    #[contract(effect = "stateChanging")]
    fn request(&mut self, tag: u64, seed: [u8; 32]);

    /// Closes the round to requests and opens the next, which must be `number`.
    #[contract(effect = "stateChanging")]
    fn turn(&mut self, number: u64, commitment: [u8; 32]);

    /// Answers a request of a closed round. Anyone with the secret may.
    #[contract(effect = "stateChanging")]
    fn fulfil(&mut self, app: &ContractAddress, tag: u64, secret: [u8; 32]);
}

/// Implemented by a contract that asks for random values.
#[contract]
pub trait FlybyRandomApp {
    /// Check the caller is the random contract. `value` is the SHA-256 of the
    /// round's secret, your address, the tag (big-endian) and the seed.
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
mod tests {
    use super::*;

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
