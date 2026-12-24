//! Predict: will the price be higher in half a minute? Everyone stakes on up
//! or down, and the side that is right wins from the other as much as it put up
//! itself. There is no house. Its Stellar half is `apps/predict/stellar`.
//!
//! The tokens held always cover every stake that is not claimed yet.
#![cfg_attr(not(feature = "dev"), no_std)]

use flyby_engine::*;
use thruput_erc20_if::ERC20Client;
use thruput_sdk::storage::{Balance, Deletable, Map, Value};
use thruput_sdk::*;

thruput_sdk::declare_mock_contract!();

const MS: u64 = 1_000_000;
/// Stakes are taken for one round, which then runs for as long again.
pub const ROUND_MS: u32 = 30_000;
/// Stakes stop this long before the start price is read. It is longer than the
/// feed repeats a silent source (0.5 s) and `STALE_MS` together, so nobody can
/// stake on a move the feed has yet to show.
pub const CLOSED_MS: u32 = 4_000;
/// An older price is not used.
pub const STALE_MS: u64 = 1_000;
/// A turn may come this much early, as one can be late by less than the next.
const SLACK_MS: u64 = 500;
/// A turn this late has been given up by the operator, though its task still stands.
pub const GIVEN_UP_MS: u64 = 60_000;
/// The smallest stake, 0.1 XLM: the contract pays for the storage of each one.
pub const LEAST: i128 = 1_000_000;
/// Small enough that no share of a pot can overflow.
pub const MOST: i128 = 1 << 50;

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
    /// When this round opened and the one before it started to run.
    pub turned: TimePoint,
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

/// A round opened, and the one before it runs from `start`.
#[derive(Event, Clone, Debug)]
pub struct TurnEvent {
    pub market: Market,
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
    market: Value<Market>,
    /// False once the market has gone home.
    here: Value<bool>,
    /// By round and side. Balances, so any number of stakes fit in one block.
    pots: Map<(u64, bool), Balance>,
    stakes: Map<(u64, bool), Map<ContractAddress, Balance>>,
    /// From a round's first stake on.
    closed: Map<u64, Value<Closed>>,
    /// The last round with stakes, as Stellar keeps it.
    last: Value<State>,
}

/// Nanoseconds since then.
fn past(then: TimePoint) -> u64 {
    (*get_block_timepoint()).saturating_sub(*then)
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

fn encode(round: u64, closed: &Closed) -> State {
    let mut bytes = [0; 57];
    bytes[..8].copy_from_slice(&round.to_be_bytes());
    bytes[8..16].copy_from_slice(&closed.start.to_be_bytes());
    bytes[16..24].copy_from_slice(&closed.end.to_be_bytes());
    bytes[24..40].copy_from_slice(&closed.up.to_be_bytes());
    bytes[40..56].copy_from_slice(&closed.down.to_be_bytes());
    bytes[56] = closed.outcome as u8;
    let state = bytes.as_slice().try_into().ok();
    state.or_throw(PredictError::WrongMarket)
}

impl Predict {
    fn running(&self) -> Option<Market> {
        let here = self.here.try_get().none_if_missing().unwrap_or(false);
        here.then(|| self.market.get())
    }

    fn price(&self) -> Option<u64> {
        let quote = self.config.get().feed.client().quote()?;
        (past(quote.at) <= STALE_MS * MS).then_some(quote.price)
    }

    /// Writes down how a round ended, and returns it for Stellar.
    fn close(&mut self, round: u64, start: u64, end: u64) -> State {
        let (up, down) = self.pots(round);
        let closed = Closed {
            outcome: outcome(start, end, up, down),
            start,
            end,
            up,
            down,
        };
        self.closed.at_mut(&round).set_exclusive(&closed);
        for (side, pot) in [(true, up), (false, down)] {
            if pot > 0 {
                self.pots.at_mut(&(round, side)).delete_exclusive();
            }
        }
        log_event(&ClosedEvent { round, closed });
        let state = encode(round, &closed);
        self.last.set_exclusive(&state);
        state
    }

    fn start_timer(&self, market: u64) {
        let tasks = self.config.get().tasks;
        tasks.client().schedule(market, ROUND_MS, u32::MAX);
    }
}

#[contract(throws = PredictError, emits(StakeEvent, TurnEvent, ClosedEvent))]
impl Predict {
    pub fn initialize(&mut self, config: &Config) {
        ensure(
            self.config.try_get().none_if_missing().is_none(),
            PredictError::AlreadyInitialized,
        );
        self.config.set_exclusive(config);
    }

    pub fn market(&self) -> Option<Market> {
        self.running()
    }

    /// What is staked on up and on down in a round that is not over.
    pub fn pots(&self, round: u64) -> (i128, i128) {
        let side = |up| self.pots.at(&(round, up)).get();
        (side(true), side(false))
    }

    pub fn result(&self, round: u64) -> Option<Closed> {
        let over = self.running().is_none_or(|m| round + 1 < m.open);
        let closed = self.closed.at(&round).try_get().none_if_missing();
        closed.filter(|_| over)
    }

    /// What a player has on up and on down in a round, and has not claimed.
    pub fn stake_of(&self, round: u64, player: &ContractAddress) -> (i128, i128) {
        let side = |up| self.stakes.at(&(round, up)).at(player).get();
        (side(true), side(false))
    }

    /// Stakes on the open round.
    pub fn stake(&mut self, round: u64, up: bool, amount: i128) {
        let market = self.running().or_throw(PredictError::WrongMarket);
        let since = past(market.turned);
        ensure(
            round == market.open && since < (ROUND_MS - CLOSED_MS) as u64 * MS,
            PredictError::Closed,
        );
        ensure((LEAST..=MOST).contains(&amount), PredictError::BadAmount);
        let player = get_caller();
        // Its place is taken now, so that the round can end even if storage runs out.
        let mut closed = self.closed.at_mut(&round);
        if closed.try_get().none_if_missing().is_none() {
            closed.set(&Closed {
                outcome: Outcome::Void,
                start: 0,
                end: 0,
                up: 0,
                down: 0,
            });
        }
        self.pots.at_mut(&(round, up)).increase(amount);
        self.stakes
            .at_mut(&(round, up))
            .at_mut(&player)
            .increase(amount);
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
        let closed = self.result(round).or_throw(PredictError::NotOver);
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
            let token = self.config.get().token;
            token.client().transfer(&player, due);
        }
    }

    /// Starts the timer again if the operator gave up on it. Anyone may; a
    /// running timer is left alone.
    pub fn wake(&mut self) {
        let market = self.running().or_throw(PredictError::WrongMarket);
        let tasks = self.config.get().tasks;
        let task = tasks.client().task(&get_current_address(), market.id);
        if task.is_none_or(|t| past(t.due) > GIVEN_UP_MS * MS) {
            self.start_timer(market.id);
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
        state: State,
        _data: Data,
    ) {
        let config = self.config.get();
        ensure(config.port == get_caller(), PredictError::NotAllowed);
        ensure(*app == config.home, PredictError::Stranger);
        ensure(self.running().is_none(), PredictError::WrongMarket);
        // A market that was here before left results under its last two numbers.
        let before = self.market.try_get().none_if_missing();
        self.market.set_exclusive(&Market {
            id: delegation,
            open: before.map_or(1, |m| m.open + 2),
            turned: get_block_timepoint(),
            start: None,
        });
        self.here.set_exclusive(&true);
        self.last.set_exclusive(&state);
        self.start_timer(delegation);
    }

    /// The market goes home when its owner asks for it on Stellar. Both rounds
    /// are void, so everyone can still claim their stake here.
    fn flyby_release(&mut self, delegation: u64) {
        let port = self.config.get().port;
        ensure(
            get_caller() == port.client().operator(),
            PredictError::NotAllowed,
        );
        let market = self.running().filter(|m| m.id == delegation);
        let open = market.or_throw(PredictError::WrongMarket).open;
        let mut last = self.last.get();
        self.here.set_exclusive(&false);
        for round in [open - 1, open] {
            if self.pots(round) != (0, 0) {
                last = self.close(round, 0, 0);
            }
        }
        port.client().release(delegation, last);
    }
}

#[contract]
impl FlybyTick for Predict {
    /// Ends the running round, starts the open one, and opens the next.
    fn flyby_tick(&mut self, id: u64) -> bool {
        let config = self.config.get();
        ensure(config.tasks == get_caller(), PredictError::NotAllowed);
        let Some(market) = self.running().filter(|m| m.id == id) else {
            return false;
        };
        let now = *get_block_timepoint();
        let ran = past(market.turned);
        let round = ROUND_MS as u64 * MS;
        let late = ran.saturating_sub(round);
        // Stakes must have been closed for a while, also after a late turn.
        if ran < round - SLACK_MS * MS {
            return true;
        }
        let price = self.price();
        let running = market.open - 1;
        if self.pots(running) != (0, 0) {
            // A round that ran far too long is not the one people staked on.
            let end = price.filter(|_| ran <= round * 2).unwrap_or(0);
            let state = self.close(running, market.start.unwrap_or(0), end);
            config.port.client().commit(id, state);
        }
        let market = Market {
            id,
            open: market.open + 1,
            // The timer keeps its beat after a late turn, and no round may be cut short. So
            // this one lasts until the beat after the next.
            turned: TimePoint::new(match late {
                _ if late <= SLACK_MS * MS => now - late,
                _ if late < round => now - late + round,
                _ => now,
            }),
            start: price,
        };
        self.market.set_exclusive(&market);
        log_event(&TurnEvent { market });
        true
    }
}
