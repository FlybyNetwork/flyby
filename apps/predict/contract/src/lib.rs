//! Predict: will the price be higher in twelve seconds? Everyone stakes on up
//! or down, and the side that is right wins from the other as much as it put up
//! itself. The contract takes no side; a bot in `house` can even them out. Its
//! Stellar half is `apps/predict/stellar`.
//!
//! The clock makes the rounds, and the feed's history decides them: whoever ends a
//! round, and however late, the result is the same.
//!
//! The tokens held always cover every stake that is not claimed yet.
#![cfg_attr(not(feature = "dev"), no_std)]

extern crate alloc;

use alloc::vec::Vec;
use flyby_engine::*;
use thruput_erc20_if::ERC20Client;
use thruput_sdk::storage::{Balance, Deletable, Map, Value};
use thruput_sdk::*;

thruput_sdk::declare_mock_contract!();

const MS: u64 = 1_000_000;
/// Round `n` takes stakes from `n` times this after 1970, and then runs for as long again. Stakes and an answer to them need
/// some seconds before `CLOSED_MS`, and whoever has seen the last result some to choose. A minute is a whole number of rounds.
pub const ROUND_MS: u64 = 12_000;
/// Stakes stop this long before a round starts to run. The price of a second can be from two
/// seconds before it, and be of a source that was silent for half a second more.
pub const CLOSED_MS: u64 = 4_000;
const SECOND_MS: u64 = 1_000;
/// How long the feed may be silent before a round has no price. A short silence must not give stakes
/// back, or whoever is losing could cause one. The operator, who can cause any, could choose the moment.
pub const WAIT: u64 = 30;
/// The feed forgets a price after a week. Before that starts, a round has no result any more:
/// else whoever ends it would choose the moment, and with it the price that is left.
pub const FORGOTTEN: u64 = 604_800 - 2 * WAIT;
/// The smallest stake, 0.1 XLM: the contract pays for the storage of each one.
pub const LEAST: i128 = 1_000_000;
/// Small enough that no share of a pot can overflow.
pub const MOST: i128 = 1 << 50;

/// What Stellar keeps: how many rounds had stakes, went up and went down, 8 bytes each, then what the market holds and
/// what it owes for stakes, 16 bytes each, then the newest rounds, newest first. Zeros stand for one there is not yet.
pub const STATE: usize = HEAD + KEPT * ROUND;
const HEAD: usize = 56;
pub const KEPT: usize = 10;
/// Its number, both prices, both pots and the outcome.
const ROUND: usize = 57;

#[contract_exception]
pub enum PredictError {
    AlreadyInitialized = 1,
    NotAllowed = 2,
    /// The market came from a contract other than this one's on Stellar.
    Stranger = 3,
    /// The market is not on the session, or is here already.
    WrongMarket = 4,
    /// The round takes no stakes: not yet, or no longer.
    Closed = 5,
    BadAmount = 6,
    /// The round has no result yet.
    NotOver = 7,
    NothingToClaim = 8,
}

#[contract_type]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Config {
    pub port: Address<FlybyPortClient>,
    /// The market's contract on Stellar.
    pub home: StellarAddress,
    pub tasks: Address<FlybyTasksClient>,
    pub token: Address<ERC20Client>,
    pub feed: Address<FlybyFeedClient>,
}

/// Round `open` takes stakes while the one before it runs.
#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Market {
    /// The delegation it runs on.
    pub id: u64,
    pub open: u64,
    /// The price the running round started from, if there was one.
    pub start: Option<u64>,
}

#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    Up = 0,
    Down = 1,
    /// Everyone gets their stake back.
    Void = 2,
}

#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Closed {
    pub outcome: Outcome,
    /// Zero for a price that was missing.
    pub start: u64,
    pub end: u64,
    /// What was staked on each side.
    pub up: i128,
    pub down: i128,
}

impl Closed {
    /// What a player gets who had this much on up and on down. Only what the other side
    /// matches is at risk, so a tiny stake against a large one can win only a tiny sum.
    pub fn due(&self, up: i128, down: i128) -> i128 {
        let (right, wrong, won, lost) = match self.outcome {
            Outcome::Void => return up + down,
            Outcome::Up => (self.up, self.down, up, down),
            Outcome::Down => (self.down, self.up, down, up),
        };
        let matched = right.min(wrong);
        won + won * matched / right + lost * (wrong - matched) / wrong
    }
}

#[derive(Event, Clone, Debug)]
pub struct StakeEvent {
    #[topic]
    pub round: u64,
    pub player: ContractAddress,
    pub up: bool,
    pub amount: i128,
}

#[derive(Event, Clone, Debug)]
pub struct ClosedEvent {
    #[topic]
    pub round: u64,
    pub closed: Closed,
}

#[thruput_sdk::storage]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Predict {
    config: Value<Config>,
    /// The delegation of the market.
    market: Value<u64>,
    /// False once the market has gone home.
    here: Value<bool>,
    /// By round and side. Balances, so any number of stakes fit in one block.
    pots: Map<(u64, bool), Balance>,
    stakes: Map<(u64, bool), Map<ContractAddress, Balance>>,
    /// From a round's first stake on. Empty until the round has ended.
    closed: Map<u64, Value<Closed>>,
    /// The rounds with stakes that had not ended when the last of them got its first: three at most, or six while the
    /// feed is silent, unless the session stood still. Only first stakes write it, so that one and the end of a round fit in one block.
    begun: Value<Vec<u64>>,
    /// What all stakes that are not claimed yet can still take out.
    owed: Balance,
    /// What Stellar has or soon will, always at its full length, so that no round's end needs new storage.
    last: Value<State>,
}

fn now_ms() -> u64 {
    *get_block_timepoint() / MS
}

/// Nobody can win when a side is empty or the price did not move.
fn outcome(start: u64, end: u64, up: i128, down: i128) -> Outcome {
    if start == 0 || end == 0 || start == end || up == 0 || down == 0 {
        Outcome::Void
    } else if end > start {
        Outcome::Up
    } else {
        Outcome::Down
    }
}

fn encode(round: u64, closed: &Closed) -> [u8; ROUND] {
    let mut bytes = [0; ROUND];
    bytes[..8].copy_from_slice(&round.to_be_bytes());
    bytes[8..16].copy_from_slice(&closed.start.to_be_bytes());
    bytes[16..24].copy_from_slice(&closed.end.to_be_bytes());
    bytes[24..40].copy_from_slice(&closed.up.to_be_bytes());
    bytes[40..56].copy_from_slice(&closed.down.to_be_bytes());
    bytes[56] = closed.outcome as u8;
    bytes
}

fn number(bytes: &[u8], at: usize) -> u64 {
    u64::from_be_bytes(core::array::from_fn(|i| bytes[at + i]))
}

fn state(bytes: &[u8]) -> State {
    let state = bytes.try_into().ok();
    state.or_throw(PredictError::WrongMarket)
}

impl Predict {
    fn here(&self) -> Option<u64> {
        let here = self.here.try_get().none_if_missing().unwrap_or(false);
        here.then(|| self.market.get())
    }

    /// The middle of the prices in the first second that has any, from the one at `ms` on.
    /// None while it is not over, and 0 once there was none for too long.
    fn price(&self, ms: u64) -> Option<u64> {
        let feed = self.config.get().feed.client();
        let mut from = ms / SECOND_MS;
        let age = (now_ms() / SECOND_MS).saturating_sub(from);
        if age >= FORGOTTEN {
            return Some(0);
        }
        let mut left = age.min(WAIT);
        if left == 0 {
            return None;
        }
        let middle = |r: Range| r.low + (r.high - r.low) / 2;
        if let Some(range) = feed.range(from, 1) {
            return Some(middle(range));
        }
        if feed.range(from, left as u32).is_none() {
            return (left == WAIT).then_some(0);
        }
        while left > 1 {
            let half = left / 2;
            if feed.range(from, half as u32).is_some() {
                left = half;
            } else {
                from += half;
                left -= half;
            }
        }
        feed.range(from, 1).map(middle)
    }

    /// How a round went that was ended. It is ended once, whatever comes after.
    fn ended(&self, round: u64) -> Option<Closed> {
        let closed = self.closed.at(&round).try_get().none_if_missing();
        closed.filter(|c| c.up + c.down > 0)
    }

    /// Writes down how a round ended, also for Stellar.
    fn end(&mut self, round: u64, closed: Closed) {
        self.closed.at_mut(&round).set_exclusive(&closed);
        for (side, pot) in [(true, closed.up), (false, closed.down)] {
            if pot > 0 {
                self.pots.at_mut(&(round, side)).delete_exclusive();
            }
        }
        log_event(&ClosedEvent { round, closed });
        let last = self.last.get();
        let mut bytes = last.as_slice().to_vec();
        let mut count = |at: usize| {
            let more = number(&bytes, at).saturating_add(1);
            bytes[at..at + 8].copy_from_slice(&more.to_be_bytes());
        };
        count(0);
        match closed.outcome {
            Outcome::Up => count(8),
            Outcome::Down => count(16),
            Outcome::Void => {}
        }
        let token = self.config.get().token;
        let held = token.client().get_balance_of(&get_current_address());
        bytes[24..40].copy_from_slice(&held.to_be_bytes());
        bytes[40..56].copy_from_slice(&self.owed.get().to_be_bytes());
        // Rounds can be ended out of order.
        let newer = (0..KEPT).take_while(|i| number(&bytes, HEAD + i * ROUND) > round);
        let at = HEAD + newer.count() * ROUND;
        if at < STATE {
            bytes.copy_within(at..STATE - ROUND, at + ROUND);
            bytes[at..at + ROUND].copy_from_slice(&encode(round, &closed));
        }
        self.last.set_exclusive(&state(&bytes));
    }

    /// Ends a round that is over, if nobody did yet, and gives its result.
    fn settle(&mut self, round: u64) -> Option<Closed> {
        let closed = self.result(round)?;
        if self.ended(round).is_none() {
            self.end(round, closed);
            if let Some(market) = self.here() {
                let port = self.config.get().port;
                port.client().commit(market, self.last.get());
            }
        }
        Some(closed)
    }
}

#[contract(throws = PredictError, emits(StakeEvent, ClosedEvent))]
impl Predict {
    pub fn initialize(&mut self, config: &Config) {
        ensure(
            self.config.try_get().none_if_missing().is_none(),
            PredictError::AlreadyInitialized,
        );
        self.config.set_exclusive(config);
    }

    pub fn market(&self) -> Option<Market> {
        let open = now_ms() / ROUND_MS;
        let start = self.price(open * ROUND_MS).filter(|price| *price > 0);
        self.here().map(|id| Market { id, open, start })
    }

    /// What is staked on up and on down in a round that is not over.
    pub fn pots(&self, round: u64) -> (i128, i128) {
        let side = |up| self.pots.at(&(round, up)).get();
        (side(true), side(false))
    }

    /// How a round with stakes went, from the moment that it is over.
    pub fn result(&self, round: u64) -> Option<Closed> {
        let ended = self.ended(round);
        if ended.is_some() {
            return ended;
        }
        let (up, down) = self.pots(round);
        if up + down == 0 {
            return None;
        }
        let ends = (round + 2) * ROUND_MS;
        let end = self.price(ends)?;
        let start = self.price(ends - ROUND_MS)?;
        Some(Closed {
            outcome: outcome(start, end, up, down),
            start,
            end,
            up,
            down,
        })
    }

    /// What a player has on up and on down in a round, and has not claimed.
    pub fn stake_of(&self, round: u64, player: &ContractAddress) -> (i128, i128) {
        let side = |up| self.stakes.at(&(round, up)).at(player).get();
        (side(true), side(false))
    }

    /// Stakes on the open round.
    pub fn stake(&mut self, round: u64, up: bool, amount: i128) {
        ensure(self.here().is_some(), PredictError::WrongMarket);
        // Any number of stakes can write the same, but none fits in a block with the release, which has to know of all.
        self.here.set(&true);
        let now = now_ms();
        let open = round == now / ROUND_MS && now % ROUND_MS < ROUND_MS - CLOSED_MS;
        ensure(open, PredictError::Closed);
        ensure((LEAST..=MOST).contains(&amount), PredictError::BadAmount);
        let player = get_caller();
        let mut closed = self.closed.at_mut(&round);
        match closed.try_get().none_if_missing() {
            // The market went home during this round, and came back.
            Some(closed) => ensure(closed.up + closed.down == 0, PredictError::Closed),
            None => {
                // Its place is taken now, so that the round can end even if storage runs out.
                closed.set(&Closed {
                    outcome: Outcome::Void,
                    start: 0,
                    end: 0,
                    up: 0,
                    down: 0,
                });
                let mut begun = self.begun.get();
                begun.retain(|one| self.pots(*one) != (0, 0));
                begun.push(round);
                self.begun.set_exclusive(&begun);
                let ends = (round + 2) * ROUND_MS + SECOND_MS;
                let tasks = self.config.get().tasks;
                tasks.client().schedule(round, (ends - now) as u32, 1);
            }
        }
        self.pots.at_mut(&(round, up)).increase(amount);
        self.stakes
            .at_mut(&(round, up))
            .at_mut(&player)
            .increase(amount);
        self.owed.lazy_increase(amount);
        let token = self.config.get().token;
        token
            .client()
            .transfer_from(&player, &get_current_address(), amount);
        log_event(&StakeEvent {
            round,
            player,
            up,
            amount,
        });
    }

    /// Pays the caller what a round owes them, and deletes their stake. One that is
    /// owed nothing can be deleted too, so that it does not take up storage.
    pub fn claim(&mut self, round: u64) {
        let closed = self.settle(round).or_throw(PredictError::NotOver);
        let player = get_caller();
        let (up, down) = self.stake_of(round, &player);
        ensure(up + down > 0, PredictError::NothingToClaim);
        for (side, mine) in [(true, up), (false, down)] {
            if mine > 0 {
                self.stakes
                    .at_mut(&(round, side))
                    .at_mut(&player)
                    .delete_exclusive();
            }
        }
        let due = closed.due(up, down);
        if due > 0 {
            self.owed.lazy_decrease(due);
            let token = self.config.get().token;
            token.client().transfer(&player, due);
        }
    }
}

#[contract]
impl FlybyApp for Predict {
    fn flyby_receive(
        &mut self,
        delegation: u64,
        app: &StellarAddress,
        _key: Key,
        lent: State,
        _data: Data,
    ) {
        let config = self.config.get();
        ensure(config.port == get_caller(), PredictError::NotAllowed);
        ensure(*app == config.home, PredictError::Stranger);
        ensure(self.here().is_none(), PredictError::WrongMarket);
        let is_new = lent.as_slice().is_empty();
        ensure(is_new || lent.len() == STATE, PredictError::WrongMarket);
        let lent = if is_new { state(&[0; STATE]) } else { lent };
        self.market.set_exclusive(&delegation);
        self.here.set_exclusive(&true);
        self.last.set_exclusive(&lent);
        self.begun.set_exclusive(&Vec::new());
    }

    /// The market goes home when its owner asks for it on Stellar. Rounds that are not over
    /// are void, so everyone can still claim their stake here.
    fn flyby_release(&mut self, delegation: u64) {
        let port = self.config.get().port;
        ensure(
            get_caller() == port.client().operator(),
            PredictError::NotAllowed,
        );
        ensure(self.here() == Some(delegation), PredictError::WrongMarket);
        self.here.set_exclusive(&false);
        for round in self.begun.get() {
            if self.ended(round).is_some() {
                continue;
            }
            let (up, down) = self.pots(round);
            let closed = self.result(round).unwrap_or(Closed {
                outcome: Outcome::Void,
                start: 0,
                end: 0,
                up,
                down,
            });
            self.end(round, closed);
        }
        port.client().release(delegation, self.last.get());
    }
}

#[contract]
impl FlybyTick for Predict {
    /// Ends a round when it is over. Should this never come, the first claim does the same.
    fn flyby_tick(&mut self, round: u64) -> bool {
        let tasks = self.config.get().tasks;
        ensure(tasks == get_caller(), PredictError::NotAllowed);
        // It comes again while the last price does not.
        ensure(self.settle(round).is_some(), PredictError::NotOver);
        false
    }
}
