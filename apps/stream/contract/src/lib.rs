//! Stream: pay that builds up by the second. A payer signed the rate and the time
//! on Stellar and adds the money here. Whoever earns it can have it sent to their
//! Stellar account at any moment, and what was not earned by the end goes back.
//! Its Stellar half is `apps/stream/stellar`.
//!
//! The tokens held are always exactly what is owed and left in the streams not
//! yet over.
#![cfg_attr(not(feature = "dev"), no_std)]

extern crate alloc;

use alloc::vec::Vec;

use flyby_engine::*;
use thruput_erc20_if::ERC20Client;
use thruput_sdk::storage::{Map, RCQ, Value};
use thruput_sdk::*;

thruput_sdk::declare_mock_contract!();

const MS: u64 = 1_000_000;
const SECOND: u64 = 1000 * MS;
/// How often whoever earns gets counted what they earned since.
const BEAT: u64 = 60 * SECOND;
/// One timer ends all streams, as an app can have 1,000 at most and a stranger could take them all. This is its tag.
pub const TIMER: u64 = 0;
/// Another counts what was earned, so that many counts at once hold up no end.
pub const COUNTER: u64 = 1;
const TICK_MS: u32 = 1000;
/// The most streams that one looks after in a call, which has to fit into a transaction. The others wait for the next one.
pub const EACH_TICK: usize = 32;
/// And the most seconds that one catches up on, after a time in which nothing ran.
const CATCH_UP: u64 = 1000;
/// So late, a call has lost many blocks to others that change the same as it.
const LATE: u64 = SECOND + 500 * MS;
/// Later than this, it was dropped.
const DROPPED: u64 = 10 * SECOND;
/// How long one waits for its first money. Its time starts with that, so waiting takes
/// nothing off it.
pub const WAIT: u64 = 600 * SECOND;
/// The longest that one is here in all, as an operator replaces sessions now and then.
const LONGEST: u64 = 3 * 86_400 * SECOND;
/// Small enough that no sum here can overflow.
pub const MOST: i128 = 1 << 50;
/// The smallest payout before the end, 0.1 XLM: each one costs a transaction on Stellar. And the least that a stream starts
/// with, as each takes some of the calls every minute.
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
    /// The only one who adds money, or anyone could start its time, or take the one place that a block has for a pause.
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

/// Another number in each block, that follows no beat. One that did could always leave out the same one.
fn shuffled() -> u64 {
    const ODD: u64 = 0x9E37_79B9_7F4A_7C15;
    let mixed = (*get_block_height() as u64).wrapping_mul(ODD);
    (mixed ^ (mixed >> 32)).wrapping_mul(ODD) >> 32
}

#[thruput_sdk::storage]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Streams {
    config: Value<Config>,
    /// By delegation.
    streams: Map<u64, Value<Stream>>,
    /// Those that each timer looks after in each second. Any number can be put in the same one in one block.
    due: Map<(u64, u64), RCQ<u64>>,
    /// The last second that each is done with, and when it last ran.
    done: Map<u64, Value<(u64, TimePoint)>>,
}

impl Streams {
    fn running(&self, id: u64) -> Stream {
        let stream = self.stream(id).or_throw(StreamError::NotHere);
        ensure(!stream.over, StreamError::NotHere);
        stream
    }

    /// Has a timer look after one at `at`, or up to two seconds later.
    fn look_at(&mut self, tag: u64, id: u64, at: TimePoint) {
        let next = *get_block_timepoint() / SECOND + 1;
        let second = at.div_ceil(SECOND).max(next);
        self.due.at_mut(&(tag, second)).insert(&id);
    }

    /// Starts the timers, or starts one again if it was dropped.
    fn keep_timers(&mut self) {
        let now = get_block_timepoint();
        let tasks = self.config.get().tasks;
        for tag in [TIMER, COUNTER] {
            let timer = tasks.client().task(&get_current_address(), tag);
            if timer.is_some_and(|timer| *now <= *timer.due + DROPPED) {
                continue;
            }
            tasks.client().schedule(tag, TICK_MS, u32::MAX);
            let mut done = self.done.at_mut(&tag);
            if done.try_get().none_if_missing().is_none() {
                done.set_exclusive(&(*now / SECOND, now));
            }
        }
    }

    /// Says whose the money in a stream is: what was earned by `since` belongs to whoever earns it, and the rest to the payer.
    fn hold(&self, id: u64, stream: &Stream) {
        let token = FlybyTokenClient::new(&self.config.get().token);
        // Two numbers, as both can be the same address.
        token.hold_for(2 * id, &stream.payer.stand_in(), stream.left);
        token.hold_for(2 * id + 1, &stream.to.stand_in(), stream.owed);
    }

    /// Ends a stream whose time is up. One that got its money while it waited is looked after once more, at its end.
    fn end_if_due(&mut self, id: u64) {
        // Someone may have closed it, or the payer ended it.
        let stream = self.stream(id).filter(|stream| !stream.over);
        if let Some(stream) = stream.filter(|stream| get_block_timepoint() >= stream.ends) {
            self.finish(id, stream);
        }
    }

    /// Counts what one earned that still runs.
    fn count(&mut self, id: u64) {
        let now = get_block_timepoint();
        let stream = self.stream(id).filter(|stream| !stream.over);
        if let Some(mut stream) = stream.filter(|stream| now < stream.ends) {
            stream.earn(now);
            self.streams.at_mut(&id).set_exclusive(&stream);
            self.hold(id, &stream);
            self.look_at(COUNTER, id, TimePoint::new(*now + BEAT));
        }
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
                FlybyTokenClient::new(&token).pay_out(&to, amount);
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

    /// Adds money to a stream.
    pub fn fund(&mut self, id: u64, amount: i128) {
        let mut stream = self.running(id);
        ensure(get_caller() == stream.from, StreamError::NotAllowed);
        let now = get_block_timepoint();
        ensure(now < stream.ends, StreamError::TooLate);
        ensure(amount > 0 && amount <= MOST, StreamError::BadAmount);
        if stream.is_waiting() {
            ensure(amount >= LEAST, StreamError::BadAmount);
            stream.ends = TimePoint::new(*now + stream.time);
            stream.since = now;
            self.look_at(TIMER, id, stream.ends);
            self.look_at(COUNTER, id, TimePoint::new(*now + BEAT));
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
        FlybyTokenClient::new(&token).pay_out(&stream.to, amount);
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
        // Who adds the money, the rate, the seconds it runs, the length of the payer's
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
        let ends = TimePoint::new(*get_block_timepoint() + WAIT);
        self.keep_timers();
        self.look_at(TIMER, delegation, ends);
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
    }
}

#[contract]
impl FlybyTick for Streams {
    fn flyby_tick(&mut self, tag: u64) -> bool {
        ensure(
            self.config.get().tasks == get_caller(),
            StreamError::NotAllowed,
        );
        // Nothing here may fail, or the timer would be dropped, and with it all that wait for it.
        let now = get_block_timepoint();
        let (mut done, last) = self.done.at(&tag).get();
        let until = (*now / SECOND).min(done + CATCH_UP);
        let mut ids = Vec::new();
        while done < until && ids.len() < EACH_TICK {
            match self.due.at_mut(&(tag, done + 1)).try_consume() {
                Ok(id) => ids.push(id),
                Err(_) => done += 1,
            }
        }
        // This one is lost as a whole to a call that changes the same in the same block, like a payout to the same address, and runs
        // again in the next block. Late after that, it goes on with one alone, with another in each block or with none, and the rest
        // waits for the next second. So whoever is held up holds up no others.
        let is_late = *now > *last + LATE;
        let turn = shuffled() % (ids.len() as u64 + 1);
        for (i, id) in (0..).zip(ids) {
            match tag {
                _ if is_late && i != turn => self.look_at(tag, id, now),
                TIMER => self.end_if_due(id),
                _ => self.count(id),
            }
        }
        self.done.at_mut(&tag).set_exclusive(&(done, now));
        true
    }
}
