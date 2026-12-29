//! Exchange: an order book for one pair of tokens, matched by price and then
//! by time.
//!
//! Nobody keeps a balance here. The tokens held are at least what the open
//! orders would pay out: the quote token for every bid, the base token for
//! every ask. Sizes are counted in lots of the base token and prices in the
//! quote token's smallest unit per lot, so no trade ever rounds.
//!
//! Stellar gets a record of the market when somebody calls `save`, once a minute
//! at most. No order pays for that, but the first save after a trade takes a
//! block for itself, and an order sent for that block goes into the next one.
//! The market goes on without a record. Its Stellar half is `apps/exchange/stellar`.
#![cfg_attr(not(feature = "dev"), no_std)]

extern crate alloc;

use alloc::vec::Vec;
use core::cmp::Ordering;
use flyby_engine::*;
use thruput_erc20_if::ERC20Client;
use thruput_sdk::storage::{Deletable, Value};
use thruput_sdk::*;

thruput_sdk::declare_mock_contract!();

/// Orders kept on each side; past that, the one that promises the least goes. A promise counts
/// for half at 0.1% from the feed's price, for a third at 0.2%, and so on.
/// The whole book has to fit the 4096 bytes of one storage entry.
pub const DEPTH: usize = 32;
/// Open orders one account may have. They have to fit the 1024 bytes a call can
/// return, and so do the prices below.
pub const MINE: usize = 16;
/// Places on a full side that one account can take from others. Past that its own orders make way.
/// Our market maker needs this many.
pub const SHARE: usize = DEPTH / 4;
/// Prices shown on each side.
pub const SHOWN: usize = 24;
/// Small enough that no sum over the book can overflow.
const MOST_PRICE: u64 = 1 << 40;
const MOST_LOTS: u64 = 1 << 50;
const SECOND: u64 = 1_000_000_000;
/// Seconds between two saves, at least.
pub const SAVE_S: u64 = 60;
/// Units in a whole token, of either kind: Stellar gets prices for one of the base token.
const WHOLE: i128 = 10_000_000;
/// One quote token in the feed's prices.
const FEED_UNIT: u128 = 100_000_000;
/// Four numbers of 8 bytes and ten of 16.
const STATE: usize = 192;

#[contract_exception]
pub enum ExchangeError {
    AlreadyInitialized = 1,
    BadConfig = 2,
    BadPrice = 3,
    OrderTooSmall = 4,
    OrderTooLarge = 5,
    TooManyOrders = 6,
    NoOrder = 7,
    /// Only the port brings the record, and only the operator sends it home.
    NotAllowed = 8,
    /// The record is not here, is here already, or is another contract's.
    WrongRecord = 9,
    /// The last save was less than a minute ago.
    TooSoon = 10,
}

#[contract_type]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Config {
    pub base: Address<ERC20Client>,
    pub quote: Address<ERC20Client>,
    /// Base token units in a lot.
    pub lot: u64,
    /// Lots in the smallest order.
    pub least: u64,
    /// The pair's price: which offers a full side keeps goes by it.
    pub feed: Address<FlybyFeedClient>,
}

impl Config {
    /// The feed's newest price as the book counts it, however old.
    fn market(&self) -> Option<u64> {
        let price = self.feed.client().quote()?.price;
        u64::try_from(price as u128 * self.lot as u128 / FEED_UNIT).ok()
    }
}

/// Where the record of the market is from.
#[contract_type]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Link {
    pub port: Address<FlybyPortClient>,
    /// The market's contract on Stellar.
    pub home: StellarAddress,
}

/// The record that Stellar lent to this market.
#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Record {
    pub delegation: u64,
    /// The second, in Unix time, of the last save, or in which the record came.
    pub saved: u64,
}

/// What traded. No price here says more than that two accounts agreed on it.
#[contract_type]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Tally {
    /// All trades, with those that the record had when it came. A rollback on Stellar loses those since the last save.
    pub trades: u64,
    /// The price of the newest one and its second in Unix time, or 0.
    pub last: u64,
    pub at: u64,
    /// The second since when the three below are counted. They are 0 without a trade.
    pub from: u64,
    pub high: u64,
    pub low: u64,
    pub lots: u64,
}

impl Tally {
    fn add(&mut self, price: u64, lots: u64, now: u64) {
        let is_first = self.lots == 0;
        self.trades = self.trades.saturating_add(1);
        self.last = price;
        self.at = now;
        self.high = self.high.max(price);
        self.low = if is_first { price } else { self.low.min(price) };
        self.lots = self.lots.saturating_add(lots);
    }

    /// Goes on after a save.
    fn start_over(&mut self, now: u64) {
        (self.from, self.high, self.low, self.lots) = (now, 0, 0, 0);
    }
}

/// What a page or a maker asks about the record.
#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Kept {
    pub tally: Tally,
    pub record: Option<Record>,
}

#[contract_type]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Order {
    pub id: u64,
    pub owner: ContractAddress,
    pub price: u64,
    /// Lots not traded yet.
    pub lots: u64,
    /// The second, in Unix time, from which it no longer trades, or 0. Its tokens
    /// stay until its owner cancels it or a full side needs the room.
    pub until: u32,
}

/// Best order first.
#[contract_type]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Orders {
    pub bids: Vec<Order>,
    pub asks: Vec<Order>,
}

#[contract_type]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Level {
    pub price: u64,
    /// Of all orders at this price together.
    pub lots: u64,
}

/// Best price first.
#[contract_type]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Depth {
    pub bids: Vec<Level>,
    pub asks: Vec<Level>,
}

#[contract_type]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Book {
    /// The id the next order gets.
    pub next: u64,
    pub open: Orders,
    /// In here, so that a trade writes no second entry.
    pub tally: Tally,
}

#[contract_type]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NewOrder {
    pub buy: bool,
    pub price: u64,
    pub lots: u64,
    /// Keep in the book what does not trade at once.
    pub rest: bool,
    /// As in `Order`.
    pub until: u32,
}

#[contract_type]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Placed {
    pub id: u64,
    pub traded: u64,
    /// Quote token units paid or received for that.
    pub quote: i128,
    pub open: u64,
}

/// `price` is the maker's.
#[derive(Event, Clone, Debug)]
pub struct TradeEvent {
    #[topic]
    pub maker: ContractAddress,
    #[topic]
    pub taker: ContractAddress,
    /// The maker's order.
    pub order: u64,
    /// The taker bought.
    pub buy: bool,
    pub price: u64,
    pub lots: u64,
}

/// Another order took this one's place, and its tokens went back.
#[derive(Event, Clone, Debug)]
pub struct PushedOutEvent {
    #[topic]
    pub owner: ContractAddress,
    pub order: u64,
    pub lots: u64,
}

/// Somebody placed or cancelled orders.
#[derive(Event, Clone, Debug)]
pub struct BookEvent {
    #[topic]
    pub owner: ContractAddress,
}

#[thruput_sdk::storage]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Exchange {
    config: Value<Config>,
    /// One entry, so two calls that change the book never run side by side.
    book: Value<Book>,
    link: Value<Link>,
    record: Value<Record>,
}

#[derive(Clone, Copy, Default)]
struct Amounts {
    lots: i128,
    quote: i128,
}

/// What each account gets, or gives if it is negative.
#[derive(Default)]
struct Dues(Vec<(ContractAddress, Amounts)>);

impl Dues {
    fn of(&mut self, who: &ContractAddress) -> &mut Amounts {
        let at = self.0.iter().position(|(owner, _)| owner == who);
        let at = at.unwrap_or_else(|| {
            self.0.push((*who, Amounts::default()));
            self.0.len() - 1
        });
        &mut self.0[at].1
    }

    /// Gives an order's tokens back.
    fn release(&mut self, buy: bool, order: &Order) {
        let due = self.of(&order.owner);
        if buy {
            due.quote += worth(order.price, order.lots);
        } else {
            due.lots += order.lots as i128;
        }
    }
}

fn levels(side: &[Order], now: u64) -> Vec<Level> {
    let mut levels: Vec<Level> = Vec::new();
    for &Order { price, lots, .. } in side.iter().filter(|o| !over(o.until, now)) {
        if let Some(last) = levels.last_mut().filter(|l| l.price == price) {
            last.lots += lots;
        } else if levels.len() < SHOWN {
            levels.push(Level { price, lots });
        } else {
            break;
        }
    }
    levels
}

/// What the orders of an account hold.
fn held(open: &Orders, owner: &ContractAddress) -> Amounts {
    let mine = |o: &&Order| o.owner == *owner;
    Amounts {
        lots: open.asks.iter().filter(mine).map(|o| o.lots as i128).sum(),
        quote: (open.bids.iter().filter(mine))
            .map(|o| worth(o.price, o.lots))
            .sum(),
    }
}

fn worth(price: u64, lots: u64) -> i128 {
    price as i128 * lots as i128
}

fn now() -> u64 {
    *get_block_timepoint() / SECOND
}

fn over(until: u32, now: u64) -> bool {
    until != 0 && now >= until as u64
}

impl Book {
    fn side(&mut self, buy: bool) -> &mut Vec<Order> {
        if buy {
            &mut self.open.bids
        } else {
            &mut self.open.asks
        }
    }

    fn take_all_of(&mut self, owner: &ContractAddress, dues: &mut Dues) {
        for buy in [true, false] {
            self.side(buy).retain(|order| {
                let mine = order.owner == *owner;
                if mine {
                    dues.release(buy, order);
                }
                !mine
            });
        }
    }

    fn place(
        &mut self,
        me: &ContractAddress,
        new: &NewOrder,
        now: u64,
        config: &Config,
        dues: &mut Dues,
    ) -> Placed {
        let mut placed = Placed {
            id: self.next,
            traded: 0,
            quote: 0,
            open: 0,
        };
        self.next += 1;
        let mut left = if over(new.until, now) { 0 } else { new.lots };
        let crosses = |price: u64| {
            if new.buy {
                price <= new.price
            } else {
                price >= new.price
            }
        };
        let mut tally = self.tally;
        let others = self.side(!new.buy);
        for best in others.iter_mut() {
            if left == 0 || !crosses(best.price) {
                break;
            }
            // Nobody trades with themselves: their older order gives way.
            if best.owner == *me {
                dues.release(!new.buy, best);
                best.lots = 0;
                continue;
            }
            // Left where it is, or this call would pay for sending its tokens back.
            if over(best.until, now) {
                continue;
            }
            let lots = left.min(best.lots);
            let quote = worth(best.price, lots);
            left -= lots;
            best.lots -= lots;
            placed.traded += lots;
            placed.quote += quote;
            tally.add(best.price, lots, now);
            let maker = dues.of(&best.owner);
            if new.buy {
                maker.quote += quote;
            } else {
                maker.lots += lots as i128;
            }
            log_event(&TradeEvent {
                maker: best.owner,
                taker: *me,
                order: best.id,
                buy: new.buy,
                price: best.price,
                lots,
            });
        }
        others.retain(|o| o.lots > 0);
        self.tally = tally;

        let mine = dues.of(me);
        if new.buy {
            mine.lots += placed.traded as i128;
            mine.quote -= placed.quote;
        } else {
            mine.lots -= placed.traded as i128;
            mine.quote += placed.quote;
        }
        if new.rest && left > 0 {
            let order = Order {
                id: placed.id,
                owner: *me,
                price: new.price,
                lots: left,
                until: new.until,
            };
            self.rest(new.buy, order, now, config, dues);
        }
        placed
    }

    /// Leaves an order on offer. A side that is then too full gives up the order that
    /// promises the least, of equal ones the worse price, then the newer. A thousandth behind the
    /// feed's price a promise counts half, two thousandths behind a third, and so on: small orders
    /// near it must not push out all others, nor large ones a little behind. It is not measured from
    /// the best order, as a tiny one at an absurd price would then make all others look far away.
    /// Whoever has more than their share there loses one of their own, or one that is over.
    fn rest(&mut self, buy: bool, order: Order, now: u64, config: &Config, dues: &mut Dues) {
        let side = self.side(buy);
        let ahead = side.partition_point(|o| match o.price.cmp(&order.price) {
            Ordering::Equal => true,
            Ordering::Greater => buy,
            Ordering::Less => !buy,
        });
        let id = order.id;
        let mine = dues.of(&order.owner);
        if buy {
            mine.quote -= worth(order.price, order.lots);
        } else {
            mine.lots -= order.lots as i128;
        }
        side.insert(ahead, order);
        if side.len() <= DEPTH {
            return;
        }
        // Counted in the token it holds: anyone can ask a high price for little.
        let market = config.market().filter(|&price| price > 0);
        let behind = |price: u64| {
            let Some(market) = market else { return 0 };
            let off = if buy {
                market.saturating_sub(price)
            } else {
                price.saturating_sub(market)
            };
            off as i128 * 10_000 / market as i128
        };
        let promise = |o: &Order| {
            let held = match (over(o.until, now), buy) {
                (true, _) => 0,
                (_, true) => worth(o.price, o.lots),
                (_, false) => o.lots as i128,
            };
            held * 10_000 / (10 + behind(o.price))
        };
        let me = side[ahead].owner;
        let is_within = side.iter().filter(|o| o.owner == me).count() <= SHARE;
        let least = (0..side.len())
            .rev()
            .filter(|&i| is_within || side[i].owner == me || over(side[i].until, now))
            .min_by_key(|&i| promise(&side[i]));
        let gone = side.remove(least.unwrap_or(ahead));
        dues.release(buy, &gone);
        if gone.id != id {
            log_event(&PushedOutEvent {
                owner: gone.owner,
                order: gone.id,
                lots: gone.lots,
            });
        }
    }
}

impl Exchange {
    fn record(&self) -> Option<Record> {
        self.record.try_get().none_if_missing()
    }

    /// The market as Stellar gets it, in the tokens' smallest units. What is counted from save to save starts again.
    fn sum_up(&mut self, now: u64) -> State {
        let config = self.config.get();
        let mut book = self.book.get();
        let lot = config.lot as i128;
        let price = |price: u64| price as i128 * WHOLE / lot;
        let best = |side: &[Order]| {
            side.iter()
                .find(|o| !over(o.until, now))
                .map_or(0, |o| price(o.price))
        };
        let here = get_current_address();
        let Tally {
            trades,
            last,
            at,
            from,
            high,
            low,
            lots,
        } = book.tally;
        let mut bytes = Vec::with_capacity(STATE);
        for time in [now, from, trades, at] {
            bytes.extend_from_slice(&time.to_be_bytes());
        }
        for amount in [
            price(last),
            price(high),
            price(low),
            lots as i128 * lot,
            best(&book.open.bids),
            best(&book.open.asks),
            config.base.client().get_balance_of(&here),
            book.open.asks.iter().map(|o| o.lots as i128 * lot).sum(),
            config.quote.client().get_balance_of(&here),
            book.open.bids.iter().map(|o| worth(o.price, o.lots)).sum(),
        ] {
            bytes.extend_from_slice(&amount.to_be_bytes());
        }
        if lots > 0 {
            book.tally.start_over(now);
            self.book.set_exclusive(&book);
        }
        let state = bytes.as_slice().try_into().ok();
        state.or_throw(ExchangeError::WrongRecord)
    }

    /// Moves everybody's tokens, and says what is still held for them. The caller's come in first, as they may be
    /// what the others are paid with.
    fn settle(config: &Config, me: &ContractAddress, dues: &Dues, before: &Orders, after: &Orders) {
        let lot = config.lot as i128;
        let here = get_current_address();
        for (who, due) in &dues.0 {
            if who == me {
                for (token, amount) in [(&config.base, due.lots * lot), (&config.quote, due.quote)]
                {
                    if amount < 0 {
                        token.client().transfer_from(me, &here, -amount);
                    }
                }
            }
        }
        for (who, due) in &dues.0 {
            for (token, amount) in [(&config.base, due.lots * lot), (&config.quote, due.quote)] {
                if amount > 0 {
                    token.client().transfer(who, amount);
                }
            }
            let (had, has) = (held(before, who), held(after, who));
            for (token, had, has) in [
                (&config.base, had.lots * lot, has.lots * lot),
                (&config.quote, had.quote, has.quote),
            ] {
                if had != has {
                    FlybyTokenClient::new(&token.address()).hold_for(0, who, has);
                }
            }
        }
    }
}

#[contract(throws = ExchangeError, emits(TradeEvent, PushedOutEvent, BookEvent))]
impl Exchange {
    pub fn initialize(
        &mut self,
        base: &Address<ERC20Client>,
        quote: &Address<ERC20Client>,
        lot: u64,
        least: u64,
        feed: &Address<FlybyFeedClient>,
        link: &Link,
    ) {
        ensure(
            self.config.try_get().none_if_missing().is_none(),
            ExchangeError::AlreadyInitialized,
        );
        // In another lot a price would lose some on its way through Stellar.
        let sound = (1..=MOST_PRICE).contains(&lot)
            && WHOLE % lot as i128 == 0
            && (1..=MOST_LOTS).contains(&least);
        ensure(
            sound && base.address() != quote.address(),
            ExchangeError::BadConfig,
        );
        self.config.set_exclusive(&Config {
            base: *base,
            quote: *quote,
            lot,
            least,
            feed: *feed,
        });
        self.link.set_exclusive(link);
        self.book.set_exclusive(&Book {
            next: 1,
            open: Orders {
                bids: Vec::new(),
                asks: Vec::new(),
            },
            tally: Tally {
                from: now(),
                ..Tally::default()
            },
        });
    }

    pub fn config(&self) -> Config {
        self.config.get()
    }

    /// Tells anyone where to read the market on Stellar.
    pub fn link(&self) -> Link {
        self.link.get()
    }

    /// What the next save would tell of trades, and when the last one was.
    pub fn kept(&self) -> Kept {
        Kept {
            tally: self.book.get().tally,
            record: self.record(),
        }
    }

    /// Sends Stellar what the market is like now. Anyone may ask for it, once a minute.
    pub fn save(&mut self) {
        let record = self.record().or_throw(ExchangeError::WrongRecord);
        let now = now();
        ensure(now >= record.saved + SAVE_S, ExchangeError::TooSoon);
        let state = self.sum_up(now);
        let Record { delegation, .. } = record;
        self.record.set_exclusive(&Record {
            delegation,
            saved: now,
        });
        self.link.get().port.client().commit(delegation, state);
    }

    /// What is on offer at the best prices.
    pub fn depth(&self) -> Depth {
        let (open, now) = (self.book.get().open, now());
        Depth {
            bids: levels(&open.bids, now),
            asks: levels(&open.asks, now),
        }
    }

    /// An account's open orders, with those whose time is over.
    pub fn orders(&self, owner: &ContractAddress) -> Orders {
        let mut open = self.book.get().open;
        open.bids.retain(|o| o.owner == *owner);
        open.asks.retain(|o| o.owner == *owner);
        open
    }

    /// Places orders one after the other, all of them or none. With `replace`
    /// the caller's open orders are cancelled first, in the same step.
    pub fn place(&mut self, orders: &Vec<NewOrder>, replace: bool) -> Vec<Placed> {
        let config = self.config.get();
        let me = get_caller();
        let mut book = self.book.get();
        let (before, now) = (book.open.clone(), now());
        let mut dues = Dues::default();
        if replace {
            book.take_all_of(&me, &mut dues);
        }
        ensure(orders.len() <= MINE, ExchangeError::TooManyOrders);
        let mut placed = Vec::with_capacity(orders.len());
        for order in orders {
            ensure(
                (1..=MOST_PRICE).contains(&order.price),
                ExchangeError::BadPrice,
            );
            ensure(order.lots >= config.least, ExchangeError::OrderTooSmall);
            ensure(order.lots <= MOST_LOTS, ExchangeError::OrderTooLarge);
            placed.push(book.place(&me, order, now, &config, &mut dues));
        }
        let open = book.open.bids.iter().chain(&book.open.asks);
        let mine: Vec<_> = open.filter(|o| o.owner == me).collect();
        ensure(mine.len() <= MINE, ExchangeError::TooManyOrders);
        // Only now, as a later order can take an earlier one off.
        for order in &mut placed {
            order.open = mine.iter().find(|o| o.id == order.id).map_or(0, |o| o.lots);
        }
        // One call a block can write the book, so a call without effect must not.
        if book.open == before {
            return placed;
        }
        self.book.set_exclusive(&book);
        Self::settle(&config, &me, &dues, &before, &book.open);
        log_event(&BookEvent { owner: me });
        placed
    }

    /// Cancels one of the caller's orders and gives its tokens back.
    pub fn cancel(&mut self, order: u64) {
        let me = get_caller();
        let mut book = self.book.get();
        let before = book.open.clone();
        let mut dues = Dues::default();
        for buy in [true, false] {
            let side = book.side(buy);
            let at = side.iter().position(|o| o.id == order && o.owner == me);
            if let Some(at) = at {
                dues.release(buy, &side.remove(at));
            }
        }
        ensure(!dues.0.is_empty(), ExchangeError::NoOrder);
        self.book.set_exclusive(&book);
        Self::settle(&self.config.get(), &me, &dues, &before, &book.open);
        log_event(&BookEvent { owner: me });
    }
}

#[contract]
impl FlybyApp for Exchange {
    /// The count goes on from what Stellar has, and so does the last price until there is a new one.
    fn flyby_receive(
        &mut self,
        delegation: u64,
        app: &StellarAddress,
        _key: Key,
        state: State,
        _data: Data,
    ) {
        let link = self.link.get();
        ensure(link.port == get_caller(), ExchangeError::NotAllowed);
        ensure(
            *app == link.home && self.record().is_none(),
            ExchangeError::WrongRecord,
        );
        let state = state.as_slice();
        if !state.is_empty() {
            ensure(state.len() == STATE, ExchangeError::WrongRecord);
            let half = |i: usize| u64::from_be_bytes(core::array::from_fn(|k| state[i * 8 + k]));
            let mut book = self.book.get();
            book.tally.trades = book.tally.trades.saturating_add(half(2));
            if book.tally.at == 0 {
                // Its upper half is 0: no price is that high.
                let lot = self.config.get().lot as i128;
                book.tally.last = (half(5) as i128 * lot / WHOLE) as u64;
                book.tally.at = half(3);
            }
            self.book.set_exclusive(&book);
        }
        self.record.set_exclusive(&Record {
            delegation,
            saved: now(),
        });
    }

    /// The record goes home with all there is to tell. The market goes on, and counts from nothing for the next one.
    fn flyby_release(&mut self, delegation: u64) {
        let port = self.link.get().port;
        ensure(
            get_caller() == port.client().operator(),
            ExchangeError::NotAllowed,
        );
        let record = self.record().filter(|r| r.delegation == delegation);
        ensure(record.is_some(), ExchangeError::WrongRecord);
        let state = self.sum_up(now());
        let mut book = self.book.get();
        book.tally.trades = 0;
        self.book.set_exclusive(&book);
        self.record.delete_exclusive();
        port.client().release(delegation, state);
    }
}
