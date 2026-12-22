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
pub type Data = BytesM<1024>;

#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StellarAddress {
    /// A `G…` address.
    Account([u8; 32]) = 0,
    /// A `C…` address.
    Contract([u8; 32]) = 1,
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
    /// Arrivals from Stellar are taken once each, in order.
    WrongArrival = 3,
    NotYourRecord = 4,
    UnknownToken = 5,
}

/// New state for a record on Stellar. Commits and actions of one app made in
/// one transaction reach Stellar together.
#[derive(Event, Clone, Debug)]
pub struct CommitEvent {
    #[topic]
    pub delegation: u64,
    pub app: StellarAddress,
    pub key: Key,
    pub number: u64,
    pub state: State,
    pub release: bool,
}

/// A call to make on Stellar once the commit in the same transaction lands.
#[derive(Event, Clone, Debug)]
pub struct ActionEvent {
    #[topic]
    pub delegation: u64,
    pub app: StellarAddress,
    pub contract: StellarAddress,
    pub data: Data,
}

/// The session's side of the hub on Stellar.
#[contract(throws = PortError, emits(CommitEvent, ActionEvent))]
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
    /// `from`, or none if no price was posted in them. Goes back one hour.
    #[contract(effect = "readOnly")]
    fn range(&self, from: u64, seconds: u32) -> Option<Range>;
}
