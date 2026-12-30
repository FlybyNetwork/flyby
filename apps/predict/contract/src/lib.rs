//! Predict: will the price be higher in ten seconds? The bank takes the other side of a bet in the same call, and whoever
//! is right gets `PAYS` hundredths of the stake. Its Stellar half is `apps/predict/stellar`.
//!
//! A bet starts at a price that comes after it: a timer reads it `START_MS` later. The feed is a moment behind the exchange,
//! so whoever watches that would else bet on a price that they know to be old.
//!
//! A bet ends as it began, at the newest price: the timer reads it a moment after the end. If nobody does so in time, the
//! feed's history decides, and then the result is the same whoever settles the bet, and however late.
//!
//! The tokens held always cover the bank and twice every open stake.
#![cfg_attr(not(feature = "dev"), no_std)]

extern crate alloc;

use alloc::vec::Vec;
use flyby_engine::*;
use thruput_erc20_if::ERC20Client;
use thruput_sdk::storage::{Balance, Deletable, Map, Value};
use thruput_sdk::*;

thruput_sdk::declare_mock_contract!();

const MS: u64 = 1_000_000;
const SECOND_MS: u64 = 1_000;
/// How long a bet runs.
pub const RUN_MS: u64 = 10_000;
/// A bet gets its start price this long after it came, which is about as long as the feed is behind the exchange.
pub const START_MS: u64 = 200;
/// One that has none by then never counts, and its stake goes back.
pub const START_BY_MS: u64 = 1_000;
/// Ticks to start a bet, the last after `START_BY_MS`.
const START_TICKS: u32 = 6;
/// Added to a bet's id for the timer that starts it.
const STARTS: u64 = 1 << 63;
/// Hundredths of the stake that a win pays. The page says so before a bet. Twice would let anyone hold both sides for nothing.
pub const PAYS: i128 = 195;
/// A bet ends at the newest price only for so long after its end. Anyone can settle it then, so in a longer time somebody
/// could choose the moment.
pub const PROMPT_MS: u64 = 100;
/// No bet is taken without a price that is newer than this, and none ends at an older one.
pub const STALE_MS: u64 = 700;
/// So many seconds from the end of a bet on are looked through for a price if its timer was late. If none has one, the stake goes back.
pub const WAIT: u64 = 5;
/// The feed forgets a price after a week. Before that starts, a bet has no result any more: else whoever settles it
/// would choose the moment, and with it the price that is left.
pub const FORGOTTEN: u64 = 604_800 - 2 * WAIT;
/// The smallest stake, 1 XLM: the contract pays for the storage of each one while it is open, and the session runs only so
/// many timers for it, which should cost something to use up.
pub const LEAST: i128 = 10_000_000;
/// The bank puts no more than this part of what is free on one bet, and no more than this part of all that it has on the
/// open bets of one player,
pub const SHARE: i128 = 10;
/// and no more than this part of all that it has on the open bets of one side, which mostly win or lose together.
pub const SIDE: i128 = 4;
/// Open bets of one player.
pub const MOST_OPEN: usize = 20;
/// So many of them fit into the 1,024 bytes that a call can return.
pub const LISTED: usize = 10;
/// One call ends so many bets at most, for it not to run out of gas.
pub const AT_ONCE: usize = 10;
/// Stellar gets the record this often at most. A little less than a bet runs, as its timer's second tick has to be able to
/// send, and comes early if the first one was late.
pub const SAVE_MS: u64 = 9_000;
/// One tick to settle a bet, one to tell Stellar, and some more in case they were late.
const TICKS: u32 = 5;

/// What Stellar keeps: how many bets ended, were won and were lost, 8 bytes each, then what the market holds and what it
/// has set aside for open bets, 16 bytes each, then the newest bets that ended, newest first. Zeros stand for one there is not yet.
pub const STATE: usize = HEAD + KEPT * BET;
const HEAD: usize = 56;
pub const KEPT: usize = 10;
/// Its id, when it ended, both prices, the stake and the side.
const BET: usize = 49;

#[contract_exception]
pub enum PredictError {
    AlreadyInitialized = 1,
    NotAllowed = 2,
    /// The market came from a contract other than this one's on Stellar.
    Stranger = 3,
    /// The market is not on the session, or is here already.
    NotHere = 4,
    /// The feed's newest price is too old for a bet to start at.
    NoPrice = 5,
    TooSmall = 6,
    /// It is more than the bank puts on one bet, or on one player.
    TooLarge = 7,
    /// It is more than the bank puts on all open bets of this side.
    SideFull = 8,
    /// This player has as many open bets as one can have.
    TooMany = 9,
    /// The bet has no result yet.
    NotOver = 10,
    /// There is no such bet, or it was settled.
    NoBet = 11,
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

#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Bet {
    /// Later bets have higher ones.
    pub id: u64,
    pub player: ContractAddress,
    pub up: bool,
    pub stake: i128,
    /// The price that it started at, and zero until it has one.
    pub start: u64,
    /// When it started and when it ends, in Unix milliseconds.
    pub since: u64,
    pub ends: u64,
}

impl Bet {
    /// What the player gets for this price at the end, which is zero if there was none.
    pub fn pays(&self, end: u64) -> i128 {
        if self.start == 0 || end == 0 || end == self.start {
            self.stake
        } else if (end > self.start) == self.up {
            self.stake * PAYS / 100
        } else {
            0
        }
    }
}

/// Everything a page shows.
#[contract_type]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Look {
    pub is_open: bool,
    /// The most that the bank takes from this player on each side now.
    pub most_up: i128,
    pub most_down: i128,
    /// This player's oldest open bets, oldest first: `LISTED` at most.
    pub bets: Vec<Bet>,
}

/// When Stellar was last sent the record, in milliseconds, how many bets had ended in it, and which bet's timer comes again
/// to send what is new since, and when: one for all, as the session runs only so many timers for an app.
#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Sent {
    pub at: u64,
    pub bets: u64,
    pub by: u64,
    pub next: u64,
}

/// A bet came, and once more when it has its start price.
#[derive(Event, Clone, Debug)]
pub struct BetEvent {
    #[topic]
    pub player: ContractAddress,
    pub bet: Bet,
}

#[derive(Event, Clone, Debug)]
pub struct SettleEvent {
    #[topic]
    pub player: ContractAddress,
    pub bet: Bet,
    /// The price at the end, and zero if there was none.
    pub end: u64,
    /// `PAYS` hundredths of the stake for a win, nothing for a loss, and the stake if it came back.
    pub paid: i128,
}

#[thruput_sdk::storage]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Predict {
    config: Value<Config>,
    /// The delegation of the market.
    market: Value<u64>,
    /// False once the market has gone home.
    here: Value<bool>,
    /// What is on no bet.
    bank: Balance,
    /// The open stakes on up and on down. The bank has set aside as much for each side.
    staked: Map<bool, Balance>,
    bets: Map<u64, Value<Bet>>,
    /// The ids of a player's open bets.
    open: Map<ContractAddress, Value<Vec<u64>>>,
    newest: Value<u64>,
    /// What Stellar has or soon will, always at its full length, so that no bet's end needs new storage.
    last: Value<State>,
    sent: Value<Sent>,
}

fn now_ms() -> u64 {
    *get_block_timepoint() / MS
}

fn number(bytes: &[u8], at: usize) -> u64 {
    u64::from_be_bytes(core::array::from_fn(|i| bytes[at + i]))
}

fn state(bytes: &[u8]) -> State {
    let state = bytes.try_into().ok();
    state.or_throw(PredictError::NotHere)
}

fn encode(bet: &Bet, end: u64) -> [u8; BET] {
    let mut bytes = [0; BET];
    for (place, n) in bytes.chunks_mut(8).zip([bet.id, bet.ends, bet.start, end]) {
        place.copy_from_slice(&n.to_be_bytes());
    }
    bytes[32..48].copy_from_slice(&bet.stake.to_be_bytes());
    bytes[48] = u8::from(bet.up);
    bytes
}

impl Predict {
    fn here(&self) -> Option<u64> {
        let here = self.here.try_get().none_if_missing().unwrap_or(false);
        here.then(|| self.market.get())
    }

    fn token(&self) -> ERC20Client {
        self.config.get().token.client()
    }

    /// Says that a player has this much on a bet. While it is open that is the stake: how it ends is still nobody's word.
    fn hold(&self, bet: u64, player: &ContractAddress, amount: i128) {
        let token = self.config.get().token;
        FlybyTokenClient::new(&token).hold_for(bet, player, amount);
    }

    fn open_of(&self, player: &ContractAddress) -> Vec<u64> {
        let open = self.open.at(player).try_get().none_if_missing();
        open.unwrap_or_default()
    }

    /// All open stakes. The bank has set aside as much for them.
    fn staked_in_all(&self) -> i128 {
        self.staked.at(&true).get() + self.staked.at(&false).get()
    }

    /// The most that the bank puts on one bet of this player, and what is left of what it puts on this side.
    fn most(&self, player: &ContractAddress, up: bool) -> (i128, i128) {
        let bank = self.bank.get();
        let all = bank + self.staked_in_all();
        let open = self.open_of(player).into_iter();
        let theirs: i128 = open.map(|id| self.bets.at(&id).get().stake).sum();
        let one = (bank / SHARE).min(all / SHARE - theirs);
        (one.max(0), (all / SIDE - self.staked.at(&up).get()).max(0))
    }

    /// The feed's newest price, unless it is too old.
    fn newest_price(&self) -> Option<u64> {
        let quote = self.config.get().feed.client().quote()?;
        (now_ms().saturating_sub(*quote.at / MS) <= STALE_MS).then_some(quote.price)
    }

    /// The price that a bet ends at, which is 0 if there was none for too long. None while there is none yet.
    ///
    /// For `PROMPT_MS` it is the newest one. From then on it is the middle of the second that the bet ends in, or of the
    /// first one after it that has a price: the feed keeps no more of a second than its lowest and highest.
    fn end_price(&self, ends: u64) -> Option<u64> {
        let late = now_ms().checked_sub(ends)?;
        if late <= PROMPT_MS {
            return self.newest_price();
        }
        let (from, now) = (ends / SECOND_MS, now_ms() / SECOND_MS);
        let age = now - from;
        if age >= FORGOTTEN {
            return Some(0);
        }
        let feed = self.config.get().feed.client();
        let range = (from..now.min(from + WAIT)).find_map(|second| feed.range(second, 1));
        range
            .map(|r| r.low + (r.high - r.low) / 2)
            .or((age >= WAIT).then_some(0))
    }

    /// Writes down how a bet ended, for Stellar.
    fn note(&mut self, bet: &Bet, end: u64, paid: i128) {
        let last = self.last.get();
        let mut bytes = last.as_slice().to_vec();
        let mut count = |at: usize| {
            let more = number(&bytes, at).saturating_add(1);
            bytes[at..at + 8].copy_from_slice(&more.to_be_bytes());
        };
        count(0);
        if paid > bet.stake {
            count(8);
        } else if paid == 0 {
            count(16);
        }
        // Bets can be settled out of order.
        let newer = (0..KEPT).take_while(|i| number(&bytes, HEAD + i * BET) > bet.id);
        let at = HEAD + newer.count() * BET;
        if at < STATE {
            bytes.copy_within(at..STATE - BET, at + BET);
            bytes[at..at + BET].copy_from_slice(&encode(bet, end));
        }
        self.keep(bytes);
    }

    /// Keeps the record, with what the market holds and has set aside now. Exclusive, so none of two bets is missing in it.
    fn keep(&mut self, mut bytes: Vec<u8>) {
        let held = self.token().get_balance_of(&get_current_address());
        bytes[24..40].copy_from_slice(&held.to_be_bytes());
        bytes[40..56].copy_from_slice(&self.owed().to_be_bytes());
        self.last.set_exclusive(&state(&bytes));
    }

    /// Sends Stellar what it does not have yet, for the contract there to check it before it takes it over. Says whether this
    /// bet's timer has to come again for it. `ends` is whether this call ended a bet.
    fn send(&mut self, id: u64, ends: bool) -> bool {
        let Some(market) = self.here() else {
            return false;
        };
        let (last, sent, now) = (self.last.get(), self.sent.get(), now_ms());
        let bets = number(last.as_slice(), 0);
        if bets == sent.bets {
            return false;
        }
        if now < sent.next && id != sent.by {
            // That timer may be sending in this very block, without this call's bets. Then one of the two has to run again.
            // Bets that ended in an earlier block it sees, and a call that ended none may hold up nobody's end.
            if ends && now >= sent.at + SAVE_MS {
                self.sent.set_exclusive(&sent);
            }
            return false;
        }
        if now < sent.at + SAVE_MS {
            let next = now + RUN_MS;
            self.sent.set_exclusive(&Sent {
                by: id,
                next,
                ..sent
            });
            return true;
        }
        self.sent.set_exclusive(&Sent {
            at: now,
            bets,
            by: 0,
            next: 0,
        });
        let Config { port, home, .. } = self.config.get();
        let data = last.as_slice().try_into().ok();
        let port = port.client();
        port.commit(market, last);
        port.act(market, &home, data.or_throw(PredictError::NotHere));
        false
    }

    /// Gives a bet its start price, the newest one if that came after the bet. Says whether to come again for it.
    fn begin(&mut self, id: u64) -> bool {
        let Some(bet) = self.bets.at(&id).try_get().none_if_missing() else {
            return false;
        };
        if bet.start > 0 {
            return false;
        }
        if now_ms() > bet.since + START_BY_MS {
            self.end(bet, 0);
            return false;
        }
        let quote = self.config.get().feed.client().quote();
        let Some(quote) = quote.filter(|quote| *quote.at / MS > bet.since) else {
            return true;
        };
        let bet = Bet {
            start: quote.price,
            ..bet
        };
        self.bets.at_mut(&id).set_exclusive(&bet);
        log_event(&BetEvent {
            player: bet.player,
            bet,
        });
        false
    }

    /// Sets a bet's timer, for ten seconds from now.
    fn come_again(&self, id: u64) {
        let tasks = self.config.get().tasks;
        tasks.client().schedule(id, RUN_MS as u32, TICKS);
    }

    /// Ends this player's bets that are over. Whatever writes the list of them does this, or players could keep the timer
    /// from it, bet by bet, until they like the price.
    fn end_due(&mut self, player: &ContractAddress) {
        let mut left = AT_ONCE;
        for id in self.open_of(player) {
            let bet = self.bets.at(&id).get();
            // Later ones end later.
            if now_ms() < bet.ends {
                break;
            }
            if let Some(end) = self.end_price(bet.ends) {
                self.end(bet, end);
                left -= 1;
            }
            if left == 0 {
                break;
            }
        }
    }

    /// Ends this bet, and what else is over of its player.
    fn finish(&mut self, bet: Bet) {
        let end = self.end_price(bet.ends);
        self.end(bet, end.or_throw(PredictError::NotOver));
        self.end_due(&bet.player);
    }

    fn end(&mut self, bet: Bet, end: u64) {
        let Bet {
            id,
            player,
            up,
            stake,
            ..
        } = bet;
        let paid = bet.pays(end);
        self.bets.at_mut(&id).delete_exclusive();
        let mut open = self.open_of(&player);
        open.retain(|one| *one != id);
        let mut slot = self.open.at_mut(&player);
        if open.is_empty() {
            slot.delete_exclusive();
        } else {
            slot.set_exclusive(&open);
        }
        self.staked.at_mut(&up).decrease(stake);
        self.bank.increase(2 * stake - paid);
        if paid > 0 {
            self.token().transfer(&player, paid);
        }
        self.hold(id, &player, 0);
        log_event(&SettleEvent {
            player,
            bet,
            end,
            paid,
        });
        // One that never started was no bet.
        if self.here().is_some() && bet.start > 0 {
            self.note(&bet, end, paid);
        }
    }
}

#[contract(throws = PredictError, emits(BetEvent, SettleEvent))]
impl Predict {
    pub fn initialize(&mut self, config: &Config) {
        ensure(
            self.config.try_get().none_if_missing().is_none(),
            PredictError::AlreadyInitialized,
        );
        self.config.set_exclusive(config);
    }

    /// What there is for `player`, with open bets whose ids are above `after`. To read on, give it the last id it told.
    pub fn look(&self, player: &ContractAddress, after: u64) -> Look {
        let [most_up, most_down] = [true, false].map(|up| {
            let (one, side) = self.most(player, up);
            one.min(side)
        });
        let open = self.open_of(player).into_iter();
        let open = open.filter(|id| *id > after).take(LISTED);
        Look {
            is_open: self.here().is_some(),
            most_up,
            most_down,
            bets: open.map(|id| self.bets.at(&id).get()).collect(),
        }
    }

    /// What the bank has on no bet.
    pub fn bank(&self) -> i128 {
        self.bank.get()
    }

    /// What is set aside for open bets: their stakes, and as much from the bank.
    pub fn owed(&self) -> i128 {
        2 * self.staked_in_all()
    }

    /// Adds to the bank. Nobody can take it out again.
    pub fn fund(&mut self, amount: i128) {
        ensure(amount > 0, PredictError::TooSmall);
        self.bank.increase(amount);
        self.token()
            .transfer_from(&get_caller(), &get_current_address(), amount);
    }

    /// Bets that the price will be higher in ten seconds, or lower. The price to beat is one that comes after this call.
    pub fn bet(&mut self, up: bool, amount: i128) -> Bet {
        ensure(self.here().is_some(), PredictError::NotHere);
        ensure(amount >= LEAST, PredictError::TooSmall);
        ensure(self.newest_price().is_some(), PredictError::NoPrice);
        let player = get_caller();
        self.end_due(&player);
        let (one, side) = self.most(&player, up);
        ensure(amount <= one, PredictError::TooLarge);
        ensure(amount <= side, PredictError::SideFull);
        let mut open = self.open_of(&player);
        ensure(open.len() < MOST_OPEN, PredictError::TooMany);

        let now = now_ms();
        // By the clock, so that they go on rising in a contract that takes over from this one.
        let newest = self.newest.try_get().none_if_missing().unwrap_or(0);
        let id = now.max(newest + 1);
        let bet = Bet {
            id,
            player,
            up,
            stake: amount,
            start: 0,
            since: now,
            ends: now + RUN_MS,
        };
        self.newest.set_exclusive(&id);
        self.bets.at_mut(&id).set_exclusive(&bet);
        open.push(id);
        self.open.at_mut(&player).set_exclusive(&open);
        self.bank.decrease(amount);
        self.staked.at_mut(&up).increase(amount);
        self.come_again(id);
        let tasks = self.config.get().tasks;
        tasks
            .client()
            .schedule(id | STARTS, START_MS as u32, START_TICKS);
        self.token()
            .transfer_from(&player, &get_current_address(), amount);
        self.hold(id, &player, amount);
        log_event(&BetEvent { player, bet });
        bet
    }

    /// Ends a bet that is over and pays it, as the timer does. Anyone may ask for it, should the timer not come.
    pub fn settle(&mut self, id: u64) {
        let bet = self.bets.at(&id).try_get().none_if_missing();
        self.finish(bet.or_throw(PredictError::NoBet));
        if self.send(id, true) {
            // Its own timer may be lost.
            self.come_again(id);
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
        ensure(self.here().is_none(), PredictError::NotHere);
        let is_new = lent.is_empty();
        ensure(is_new || lent.len() == STATE, PredictError::NotHere);
        let lent = if is_new { state(&[0; STATE]) } else { lent };
        let bets = number(lent.as_slice(), 0);
        self.market.set_exclusive(&delegation);
        self.here.set_exclusive(&true);
        self.sent.set_exclusive(&Sent {
            at: 0,
            bets,
            by: 0,
            next: 0,
        });
        self.last.set_exclusive(&lent);
    }

    /// The market goes home when its owner asks for it on Stellar. Open bets still end here and are paid, but Stellar
    /// does not hear of them.
    fn flyby_release(&mut self, delegation: u64) {
        let port = self.config.get().port;
        ensure(
            get_caller() == port.client().operator(),
            PredictError::NotAllowed,
        );
        ensure(self.here() == Some(delegation), PredictError::NotHere);
        self.here.set_exclusive(&false);
        let last = self.last.get();
        self.keep(last.as_slice().to_vec());
        port.client().release(delegation, self.last.get());
    }
}

#[contract]
impl FlybyTick for Predict {
    /// Starts a bet, and settles it when it is over. Should this never come, anyone can settle it.
    fn flyby_tick(&mut self, id: u64) -> bool {
        let tasks = self.config.get().tasks;
        ensure(tasks == get_caller(), PredictError::NotAllowed);
        if id & STARTS != 0 {
            return self.begin(id & !STARTS);
        }
        // Of one without a result yet this fails, and comes again.
        let bet = self.bets.at(&id).try_get().none_if_missing();
        let ends = bet.is_some();
        if let Some(bet) = bet {
            self.finish(bet);
        }
        self.send(id, ends)
    }
}
