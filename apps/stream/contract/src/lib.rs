//! Stream: pay that builds up by the second. A payer signed the rate and the time
//! on Stellar and adds the money here. Whoever earns it can have it sent to their
//! Stellar account at any moment, and what was not earned by the end goes back.
//! Its Stellar half is `apps/stream/stellar`.
//!
//! The tokens held are always exactly what is owed and left in the streams not
//! yet over.
#![cfg_attr(not(feature = "dev"), no_std)]

use flyby_engine::*;
use thruput_erc20_if::ERC20Client;
use thruput_sdk::storage::{Map, Value};
use thruput_sdk::*;

thruput_sdk::declare_mock_contract!();

const MS: u64 = 1_000_000;
const SECOND: u64 = 1000 * MS;
/// The soonest a timer can call.
const SOON_MS: u64 = 50;
/// The longest it waits. Each time, whoever earns gets counted what they earned since.
const BEAT_MS: u64 = 60_000;
/// How long one waits for its first money. Its time starts with that, so waiting takes
/// nothing off it.
pub const WAIT: u64 = 600 * SECOND;
/// The longest that one is here in all, as an operator replaces sessions now and then.
const LONGEST: u64 = 3 * 86_400 * SECOND;
/// Small enough that no sum here can overflow.
pub const MOST: i128 = 1 << 50;
/// The smallest payout before the end, 0.1 XLM: each one costs a transaction on Stellar.
pub const LEAST: i128 = 1_000_000;

#[contract_exception]
pub enum StreamError {
    AlreadyInitialized = 1,
    NotAllowed = 2,
    /// The record came from a contract other than this one's on Stellar.
    Stranger = 3,
    /// There is no such stream, or it is over.
    NotHere = 4,
    BadTerms = 5,
    BadAmount = 6,
    /// Its time is up.
    TooLate = 7,
    /// Not enough was earned for a payout yet.
    TooLittle = 8,
    NotOver = 9,
}

#[contract_type]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Config {
    pub port: Address<FlybyPortClient>,
    /// The streams' contract on Stellar.
    pub home: StellarAddress,
    pub tasks: Address<FlybyTasksClient>,
    pub token: Address<ERC20Client>,
}

#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Stream {
    /// Gets what is not earned, on Stellar.
    pub payer: StellarAddress,
    /// Earns, and is paid on Stellar.
    pub to: StellarAddress,
    pub per_second: i128,
    /// Before the first money, until when it waits for that.
    pub ends: TimePoint,
    /// How long it runs from the first money on, in nanoseconds.
    pub time: u64,
    /// Who puts the first money in, or anyone could start its time.
    pub from: ContractAddress,
    /// Not earned yet, as of `since`.
    pub left: i128,
    /// Earned and not paid out yet, as of `since`.
    pub owed: i128,
    pub paid: i128,
    pub since: TimePoint,
    pub over: bool,
    /// Since when it is paused. Nothing is earned until it goes on.
    pub paused: Option<TimePoint>,
}

impl Stream {
    /// It waits for its first money, and its time has not begun.
    fn is_waiting(&self) -> bool {
        self.left + self.owed + self.paid == 0
    }

    /// Moves what was earned since the last time from `left` to `owed`. Nothing is
    /// earned while nothing is left, also not once more is added.
    fn earn(&mut self, now: TimePoint) {
        if self.paused.is_some() {
            return;
        }
        let until = now.min(self.ends).max(self.since);
        let time = *until - *self.since;
        let earned = self.per_second * time as i128 / SECOND as i128;
        if earned >= self.left {
            self.owed += core::mem::take(&mut self.left);
            self.since = until;
            return;
        }
        self.left -= earned;
        self.owed += earned;
        // Only the time that was paid for: anyone may call this in every block, and
        // what is rounded down must not be lost each time.
        let paid = (earned * SECOND as i128 + self.per_second - 1) / self.per_second;
        self.since = TimePoint::new(*self.since + paid as u64);
    }
}

#[derive(Event, Clone, Debug)]
pub struct FundEvent {
    #[topic]
    pub stream: u64,
    pub amount: i128,
}

#[derive(Event, Clone, Debug)]
pub struct CollectEvent {
    #[topic]
    pub stream: u64,
    pub amount: i128,
}

#[derive(Event, Clone, Debug)]
pub struct PauseEvent {
    #[topic]
    pub stream: u64,
    /// Or it goes on.
    pub paused: bool,
}

#[derive(Event, Clone, Debug)]
pub struct OverEvent {
    #[topic]
    pub stream: u64,
    /// In all, with what was collected before.
    pub earned: i128,
    pub returned: i128,
}

#[thruput_sdk::storage]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Streams {
    config: Value<Config>,
    /// By delegation.
    streams: Map<u64, Value<Stream>>,
}

impl Streams {
    fn running(&self, id: u64) -> Stream {
        let stream = self.stream(id).or_throw(StreamError::NotHere);
        ensure(!stream.over, StreamError::NotHere);
        stream
    }

    /// Has the timer come in even steps and end it once `time` is over, and says when that is.
    fn timer(&self, id: u64, time: u64) -> TimePoint {
        let time_ms = time / MS;
        let wait = (time_ms / time_ms.div_ceil(BEAT_MS).max(1) + 1).max(SOON_MS);
        let tasks = self.config.get().tasks;
        tasks.client().schedule(id, wait as u32, u32::MAX);
        TimePoint::new(*get_block_timepoint() + time)
    }

    /// Says whose the money in a stream is: what was earned by `since` belongs to whoever earns it, and the rest to the payer.
    fn hold(&self, id: u64, stream: &Stream) {
        let token = FlybyTokenClient::new(&self.config.get().token);
        // Two numbers, as both can be the same address.
        token.hold_for(2 * id, &stream.payer.stand_in(), stream.left);
        token.hold_for(2 * id + 1, &stream.to.stand_in(), stream.owed);
    }

    fn finish(&mut self, id: u64, mut stream: Stream) {
        stream.earn(get_block_timepoint());
        let owed = core::mem::take(&mut stream.owed);
        let returned = core::mem::take(&mut stream.left);
        stream.paid += owed;
        stream.over = true;
        self.streams.at_mut(&id).set_exclusive(&stream);
        let Config { port, token, .. } = self.config.get();
        for (to, amount) in [(stream.to, owed), (stream.payer, returned)] {
            if amount > 0 {
                FlybyTokenClient::new(&token).exit(&to, amount);
            }
        }
        self.hold(id, &stream);
        let state = stream.paid.to_be_bytes()[..].try_into().ok();
        port.client()
            .release(id, state.or_throw(StreamError::BadTerms));
        log_event(&OverEvent {
            stream: id,
            earned: stream.paid,
            returned,
        });
    }
}

#[contract(throws = StreamError, emits(FundEvent, CollectEvent, PauseEvent, OverEvent))]
impl Streams {
    pub fn initialize(&mut self, config: &Config) {
        ensure(
            self.config.try_get().none_if_missing().is_none(),
            StreamError::AlreadyInitialized,
        );
        self.config.set_exclusive(config);
    }

    /// As of the last call that changed it: a page counts on from `since`.
    pub fn stream(&self, id: u64) -> Option<Stream> {
        self.streams.at(&id).try_get().none_if_missing()
    }

    /// Adds money to a stream. Anyone may once `from` did, but what is not earned goes to its payer.
    pub fn fund(&mut self, id: u64, amount: i128) {
        let mut stream = self.running(id);
        let now = get_block_timepoint();
        ensure(now < stream.ends, StreamError::TooLate);
        ensure(amount > 0 && amount <= MOST, StreamError::BadAmount);
        if stream.is_waiting() {
            ensure(get_caller() == stream.from, StreamError::NotAllowed);
            stream.ends = self.timer(id, stream.time);
            stream.since = now;
        }
        stream.earn(now);
        stream.left += amount;
        let all = stream.left + stream.owed + stream.paid;
        ensure(all <= MOST, StreamError::BadAmount);
        self.streams.at_mut(&id).set_exclusive(&stream);
        let token = self.config.get().token;
        token
            .client()
            .transfer_from(&get_caller(), &get_current_address(), amount);
        self.hold(id, &stream);
        log_event(&FundEvent { stream: id, amount });
    }

    /// Sends what was earned so far to whoever earned it, on Stellar. Anyone may
    /// ask, as it can go nowhere else.
    pub fn collect(&mut self, id: u64) {
        let mut stream = self.running(id);
        stream.earn(get_block_timepoint());
        let amount = core::mem::take(&mut stream.owed);
        ensure(amount >= LEAST, StreamError::TooLittle);
        stream.paid += amount;
        // Exclusive, so two calls in one block cannot both pay the same money.
        self.streams.at_mut(&id).set_exclusive(&stream);
        let token = self.config.get().token;
        FlybyTokenClient::new(&token).exit(&stream.to, amount);
        self.hold(id, &stream);
        log_event(&CollectEvent { stream: id, amount });
    }

    /// Stops the pay, or has it go on. Its end stays where it was, so what is not earned meanwhile goes back
    /// to the payer. Once it is so already, this does nothing.
    pub fn pause(&mut self, id: u64, paused: bool) {
        let mut stream = self.running(id);
        ensure(get_caller() == stream.from, StreamError::NotAllowed);
        ensure(!stream.is_waiting(), StreamError::NotAllowed);
        let now = get_block_timepoint();
        ensure(now < stream.ends, StreamError::TooLate);
        match stream.paused {
            None if paused => {
                stream.earn(now);
                stream.paused = Some(now);
            }
            Some(at) if !paused => {
                // What was rounded down before it still counts, or pausing often would eat a low rate.
                stream.since = TimePoint::new(*stream.since + (*now - *at));
                stream.paused = None;
            }
            _ => return,
        }
        self.streams.at_mut(&id).set_exclusive(&stream);
        self.hold(id, &stream);
        log_event(&PauseEvent { stream: id, paused });
    }

    /// Pays everyone what is theirs, once the time is up. The timer does this;
    /// anyone may, so that no money hangs on it.
    pub fn close(&mut self, id: u64) {
        let stream = self.running(id);
        ensure(get_block_timepoint() >= stream.ends, StreamError::NotOver);
        self.finish(id, stream);
        self.config.get().tasks.client().cancel(id);
    }
}

#[contract]
impl FlybyApp for Streams {
    fn flyby_receive(
        &mut self,
        delegation: u64,
        app: &StellarAddress,
        _key: Key,
        _state: State,
        data: Data,
    ) {
        let config = self.config.get();
        ensure(config.port == get_caller(), StreamError::NotAllowed);
        ensure(*app == config.home, StreamError::Stranger);
        // Who puts the first money in, the rate, the seconds it runs, the length of the payer's
        // address, and both addresses.
        let terms = data.as_slice().split_first_chunk::<32>();
        let (from, rest) = terms.or_throw(StreamError::BadTerms);
        let (per_second, rest) = rest.split_first_chunk().or_throw(StreamError::BadTerms);
        let (time, rest) = rest.split_first_chunk().or_throw(StreamError::BadTerms);
        let (length, rest) = rest.split_first().or_throw(StreamError::BadTerms);
        let both = rest.split_at_checked(*length as usize);
        let (payer, to) = both.or_throw(StreamError::BadTerms);
        let address = |bytes| StellarAddress::from_stellar(bytes).or_throw(StreamError::BadTerms);
        let per_second = i128::from_be_bytes(*per_second);
        ensure(per_second > 0 && per_second <= MOST, StreamError::BadTerms);
        let time = u64::from_be_bytes(*time).checked_mul(SECOND);
        let time = time.or_throw(StreamError::BadTerms);
        ensure(time <= LONGEST - WAIT, StreamError::BadTerms);
        let ends = self.timer(delegation, WAIT);
        self.streams.at_mut(&delegation).set_exclusive(&Stream {
            payer: address(payer),
            to: address(to),
            per_second,
            ends,
            time,
            from: ContractAddress::from(*from),
            left: 0,
            owed: 0,
            paid: 0,
            since: get_block_timepoint(),
            over: false,
            paused: None,
        });
    }

    /// The payer ended it early, on Stellar.
    fn flyby_release(&mut self, delegation: u64) {
        let port = self.config.get().port;
        ensure(
            get_caller() == port.client().operator(),
            StreamError::NotAllowed,
        );
        let stream = self.running(delegation);
        self.finish(delegation, stream);
        // A timer takes one of the 1,000 places that this contract has.
        self.config.get().tasks.client().cancel(delegation);
    }
}

#[contract]
impl FlybyTick for Streams {
    fn flyby_tick(&mut self, id: u64) -> bool {
        ensure(
            self.config.get().tasks == get_caller(),
            StreamError::NotAllowed,
        );
        // Someone may have closed it, or the payer ended it.
        let Some(mut stream) = self.stream(id).filter(|stream| !stream.over) else {
            return false;
        };
        let now = get_block_timepoint();
        if now >= stream.ends {
            self.finish(id, stream);
            return false;
        }
        if !stream.is_waiting() {
            stream.earn(now);
            self.streams.at_mut(&id).set_exclusive(&stream);
            self.hold(id, &stream);
        }
        true
    }
}
