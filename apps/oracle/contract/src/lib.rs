//! The session half of the oracle: a timer reads Flyby's price feeds and saves
//! them to Stellar. Its Stellar half is `apps/oracle/stellar`.
#![cfg_attr(not(feature = "dev"), no_std)]

extern crate alloc;

use alloc::vec::Vec;
use flyby_engine::*;
use thruput_sdk::storage::{Deletable, Map, Value};
use thruput_sdk::*;

thruput_sdk::declare_mock_contract!();

pub const LOOK_MS: u32 = 2_000;
/// A look this late has been given up by the operator, though its task still stands.
pub const GIVEN_UP_MS: u64 = 60_000;
/// Saves at once when a price has moved by one part in this many.
pub const MOVE: u64 = 1_000;
/// Saves at least this often while prices arrive: soon enough to be on Stellar
/// within the 60 seconds that it promises there.
pub const EVERY_S: u64 = 45;
/// The minutes kept for each asset, besides the one its last price is from.
pub const PAST: usize = 9;
/// The low and high go back this many seconds at most: longer than between two saves, and cheap to read.
const REACH_S: u64 = 60;
/// An asset in the record, all as big-endian u64: price, its Unix second, the low and high since
/// an earlier second, that second, and the last price of each earlier minute, newest first.
pub const NUMBERS: usize = 5 + 2 * PAST;
const SECOND: u64 = 1_000_000_000;

#[contract_exception]
pub enum OracleError {
    AlreadyInitialized = 1,
    /// The record came from a contract other than the oracle on Stellar.
    Stranger = 2,
    NotAllowed = 3,
    BadState = 4,
    /// These prices are not on the session.
    NotHere = 5,
}

#[contract_type]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Config {
    pub port: Address<FlybyPortClient>,
    /// The oracle contract on Stellar.
    pub home: StellarAddress,
    pub tasks: Address<FlybyTasksClient>,
    /// One for each asset, in the order the contract on Stellar has them.
    pub feeds: Vec<Address<FlybyFeedClient>>,
}

/// A price as saved: eight decimals, and the Unix second it is from.
#[derive(Clone, Copy, Default)]
struct Price {
    price: u64,
    at: u64,
}

#[derive(Clone, Copy)]
struct Asset {
    last: Price,
    low: u64,
    high: u64,
    since: u64,
    past: [Price; PAST],
}

#[thruput_sdk::storage]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Oracle {
    config: Value<Config>,
    /// What each record on this session last saved.
    saved: Map<u64, Value<State>>,
}

fn decode(state: &State) -> Vec<Asset> {
    let numbers = state.as_slice().as_chunks::<8>().0;
    let number = |i: usize| u64::from_be_bytes(numbers[i]);
    let price = |i: usize| Price {
        price: number(i),
        at: number(i + 1),
    };
    let starts = (0..numbers.len()).step_by(NUMBERS);
    let asset = |i: usize| Asset {
        last: price(i),
        low: number(i + 2),
        high: number(i + 3),
        since: number(i + 4),
        past: core::array::from_fn(|n| price(i + 5 + 2 * n)),
    };
    starts.map(asset).collect()
}

fn encode(assets: &[Asset]) -> State {
    let mut bytes = Vec::with_capacity(assets.len() * NUMBERS * 8);
    for asset in assets {
        let Asset {
            last,
            low,
            high,
            since,
            past,
        } = asset;
        let head = [last.price, last.at, *low, *high, *since];
        for number in head
            .into_iter()
            .chain(past.iter().flat_map(|p| [p.price, p.at]))
        {
            bytes.extend_from_slice(&number.to_be_bytes());
        }
    }
    let state = bytes.as_slice().try_into().ok();
    state.or_throw(OracleError::BadState)
}

impl Asset {
    /// With what its feed has now. A feed that stopped keeps its last price and the time of it.
    fn now(&self, feed: &Address<FlybyFeedClient>) -> Asset {
        let feed = feed.client();
        let Some(quote) = feed.quote() else {
            return *self;
        };
        let (price, at) = (quote.price, *quote.at / SECOND);
        if price == self.last.price && at == self.last.at {
            return *self;
        }
        // From the second of the last save, as more prices may have come in the rest of it.
        let since = self.last.at.clamp(at.saturating_sub(REACH_S - 1), at);
        let range = feed.range(since, (at - since + 1) as u32);
        let (low, high) = range.map_or((price, price), |r| (r.low, r.high));
        // Only minutes before this one: a time that lies ahead came from a clock that was wrong.
        let earlier = |p: &&Price| p.price > 0 && p.at / 60 < at / 60;
        let mut past = [Price::default(); PAST];
        let known = core::iter::once(&self.last).chain(&self.past);
        for (slot, price) in past.iter_mut().zip(known.filter(earlier)) {
            *slot = *price;
        }
        let last = Price { price, at };
        Asset {
            last,
            low,
            high,
            since,
            past,
        }
    }

    fn due(&self, new: &Asset) -> bool {
        let (old, new) = (self.last, new.last);
        new.at.abs_diff(old.at) >= EVERY_S
            || new.price.abs_diff(old.price) >= old.price.div_ceil(MOVE).max(1)
    }
}

#[contract(throws = OracleError)]
impl Oracle {
    pub fn initialize(&mut self, config: &Config) {
        ensure(
            self.config.try_get().none_if_missing().is_none(),
            OracleError::AlreadyInitialized,
        );
        self.config.set_exclusive(config);
    }

    /// Starts the timer again if the operator gave up on it. Anyone may; a
    /// running timer is left alone.
    pub fn wake(&mut self, delegation: u64) {
        let saved = self.saved.at(&delegation).try_get().none_if_missing();
        ensure(saved.is_some(), OracleError::NotHere);
        let tasks = self.config.get().tasks.client();
        let task = tasks.task(&get_current_address(), delegation);
        let given_up = |t: Task| *get_block_timepoint() > *t.due + GIVEN_UP_MS * 1_000_000;
        if task.is_none_or(given_up) {
            tasks.schedule(delegation, LOOK_MS, u32::MAX);
        }
    }
}

#[contract]
impl FlybyApp for Oracle {
    fn flyby_receive(
        &mut self,
        delegation: u64,
        app: &StellarAddress,
        _key: Key,
        state: State,
        _data: Data,
    ) {
        let config = self.config.get();
        ensure(config.port == get_caller(), OracleError::NotAllowed);
        ensure(*app == config.home, OracleError::Stranger);
        ensure(
            state.as_slice().len() == config.feeds.len() * NUMBERS * 8,
            OracleError::BadState,
        );
        self.saved.at_mut(&delegation).set_exclusive(&state);
        let tasks = config.tasks.client();
        tasks.schedule(delegation, LOOK_MS, u32::MAX);
    }

    /// The prices go home when their owner asks for them on Stellar.
    fn flyby_release(&mut self, delegation: u64) {
        let port = self.config.get().port;
        ensure(
            get_caller() == port.client().operator(),
            OracleError::NotAllowed,
        );
        let saved = self.saved.at(&delegation).try_get().none_if_missing();
        self.saved.at_mut(&delegation).delete_exclusive();
        port.client()
            .release(delegation, saved.or_throw(OracleError::BadState));
    }
}

#[contract]
impl FlybyTick for Oracle {
    fn flyby_tick(&mut self, delegation: u64) -> bool {
        let config = self.config.get();
        ensure(config.tasks == get_caller(), OracleError::NotAllowed);
        let Some(saved) = self.saved.at(&delegation).try_get().none_if_missing() else {
            return false;
        };
        let old = decode(&saved);
        let look = |(feed, old): (&Address<FlybyFeedClient>, &Asset)| old.now(feed);
        let new: Vec<Asset> = config.feeds.iter().zip(&old).map(look).collect();
        if old.iter().zip(&new).any(|(old, new)| old.due(new)) {
            let state = encode(&new);
            self.saved.at_mut(&delegation).set_exclusive(&state);
            config.port.client().commit(delegation, state);
        }
        true
    }
}
