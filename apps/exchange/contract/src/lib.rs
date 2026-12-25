//! Exchange: an order book for one pair of tokens, matched by price and then
//! by time.
//!
//! Nobody keeps a balance here. The tokens held are at least what the open
//! orders would pay out: the quote token for every bid, the base token for
//! every ask. Sizes are counted in lots of the base token and prices in the
//! quote token's smallest unit per lot, so no trade ever rounds.
#![cfg_attr(not(feature = "dev"), no_std)]

extern crate alloc;

use alloc::vec::Vec;
use core::cmp::Ordering;
use thruput_erc20_if::ERC20Client;
use thruput_sdk::storage::Value;
use thruput_sdk::*;

thruput_sdk::declare_mock_contract!();

/// Orders kept on each side; past that, the one that promises the least goes. A promise counts
/// for half at 0.1% from the best price, for a third at 0.2%, and so on.
/// The whole book has to fit the 4096 bytes of one storage entry.
pub const DEPTH: usize = 32;
/// Open orders one account may have. They have to fit the 1024 bytes a call can
/// return, and so do the prices below.
pub const MINE: usize = 16;
/// Prices shown on each side.
pub const SHOWN: usize = 24;
/// Small enough that no sum over the book can overflow.
const MOST_PRICE: u64 = 1 << 40;
const MOST_LOTS: u64 = 1 << 50;
const SECOND: u64 = 1_000_000_000;

#[contract_exception]
pub enum ExchangeError {
    AlreadyInitialized = 1,
    BadConfig = 2,
    BadPrice = 3,
    OrderTooSmall = 4,
    OrderTooLarge = 5,
    TooManyOrders = 6,
    NoOrder = 7,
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

    fn place(&mut self, me: &ContractAddress, new: &NewOrder, now: u64, dues: &mut Dues) -> Placed {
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
            self.rest(new.buy, order, now, dues);
        }
        placed
    }

    /// Leaves an order on offer. A side that is then too full gives up the order that
    /// promises the least, of equal ones the worse price, then the newer. A thousandth away
    /// from the best price a promise counts half, two thousandths away a third, and so on: small
    /// orders at the best price must not push out all others, nor large ones a little behind it.
    fn rest(&mut self, buy: bool, order: Order, now: u64, dues: &mut Dues) {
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
        let best = side.iter().find(|o| !over(o.until, now)).map_or(1, |o| o.price);
        let promise = |o: &Order| {
            let held = match (over(o.until, now), buy) {
                (true, _) => 0,
                (_, true) => worth(o.price, o.lots),
                (_, false) => o.lots as i128,
            };
            held * 10_000 / (10 + (o.price.abs_diff(best) as i128 * 10_000 / best as i128))
        };
        let least = (0..side.len()).rev().min_by_key(|&i| promise(&side[i]));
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
    /// Moves everybody's tokens. The caller's come in first, as they may be
    /// what the others are paid with.
    fn settle(&self, me: &ContractAddress, dues: &Dues) {
        let config = self.config.get();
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
    ) {
        ensure(
            self.config.try_get().none_if_missing().is_none(),
            ExchangeError::AlreadyInitialized,
        );
        let sound = (1..=MOST_PRICE).contains(&lot) && (1..=MOST_LOTS).contains(&least);
        ensure(
            sound && base.address() != quote.address(),
            ExchangeError::BadConfig,
        );
        self.config.set_exclusive(&Config {
            base: *base,
            quote: *quote,
            lot,
            least,
        });
        self.book.set_exclusive(&Book {
            next: 1,
            open: Orders {
                bids: Vec::new(),
                asks: Vec::new(),
            },
        });
    }

    pub fn config(&self) -> Config {
        self.config.get()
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
        let least = self.config.get().least;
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
            ensure(order.lots >= least, ExchangeError::OrderTooSmall);
            ensure(order.lots <= MOST_LOTS, ExchangeError::OrderTooLarge);
            placed.push(book.place(&me, order, now, &mut dues));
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
        self.settle(&me, &dues);
        log_event(&BookEvent { owner: me });
        placed
    }

    /// Cancels one of the caller's orders and gives its tokens back.
    pub fn cancel(&mut self, order: u64) {
        let me = get_caller();
        let mut book = self.book.get();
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
        self.settle(&me, &dues);
        log_event(&BookEvent { owner: me });
    }
}
