//! Tapline: tap a box on a moving price chart and get paid if the price
//! passes through it.
//!
//! Time is cut into columns of five seconds and price into rows, so a box is
//! a column and a row. The pool can always pay every open tap: the tokens
//! held here equal the free pool, plus every column's room, plus every open
//! payout.
//!
//! The totals of all settled taps, and a hash of the prices that decided them,
//! go to `apps/tapline/stellar` when someone calls `report`. No tap or
//! settlement waits for that, or needs it.
#![cfg_attr(not(feature = "dev"), no_std)]

extern crate alloc;

use alloc::vec::Vec;
use flyby_engine::*;
use thruput_erc20_if::ERC20Client;
use thruput_sdk::crypto::sha256;
use thruput_sdk::storage::{Balance, Deletable, Map, Value};
use thruput_sdk::*;

mod fitted;
pub mod odds;

thruput_sdk::declare_mock_contract!();

/// Length of a column in seconds.
pub const COLUMN: u64 = 5;
/// Columns on sale at once.
pub const COLUMNS: u64 = 8;
const SECOND: u64 = 1_000_000_000;
const MS: u64 = 1_000_000;
/// Taps stop when the last price is older than this.
const STALE: u64 = SECOND / 2;
/// Taps wait until prices have run unbroken this many seconds.
const WARM_UP: u64 = 60;
/// Seconds to either side in which a price will do for one that is missing.
const NEAR: u64 = 5;
/// A column can lose at most this part of the free pool,
const ROOM: i128 = 20;
/// and one tap can win at most this part of what is left of that.
const SHARE: i128 = 8;
/// No column opens while the pool is down more than this part of what is free,
/// counted over this clock hour and the one before.
const BRAKE: i128 = 10;
const HOUR: u64 = 3600 * SECOND;
/// Columns that may be over for a moment with taps on them that nobody settled yet.
const LATE: u64 = 2;
/// Two columns this far apart share a place in `owing`. The later one takes it over when it opens.
const PLACES: u64 = 64;
/// A stake that no price touched is lost only if this many of its column's seconds have one.
const ENOUGH: usize = 3;
/// The most seconds whose prices one report hashes.
pub const PROVEN: u64 = 120;
/// The most that `more` can be: with it a box is asked twice its chance.
const MOST_MORE: u64 = 1000;

#[contract_exception]
pub enum TaplineError {
    AlreadyInitialized = 1,
    NotOwner = 2,
    BadAmount = 3,
    /// The price is stale, too new to judge, or moving too fast.
    Paused = 4,
    ColumnClosed = 5,
    ColumnAlreadyOpen = 6,
    /// The box is almost certain to win or to lose.
    NotOnSale = 7,
    /// The box now pays less than the player asked for.
    OddsMoved = 8,
    StakeTooSmall = 9,
    StakeTooLarge = 10,
    ColumnFull = 11,
    AlreadyTapped = 12,
    NoTap = 13,
    TooEarly = 14,
    PoolTooSmall = 15,
    /// The pool lost too much in the last hour or two to open a column.
    LosingFast = 16,
    NotAllowed = 17,
    /// The record came from a contract other than this one's on Stellar.
    Stranger = 18,
    /// The record is not on the session, or is here already.
    WrongRecord = 19,
}

#[contract_type]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Config {
    pub owner: ContractAddress,
    pub token: Address<ERC20Client>,
    pub feed: Address<FlybyFeedClient>,
    /// Height of a row, in the feed's price units.
    pub row: u64,
    /// Asked for a box on top of its chance and the odds' own margin, in thousandths of the chance.
    pub more: u64,
    /// A column takes no taps in this many seconds before it starts.
    pub lead: u64,
    pub least_stake: i128,
}

#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Tap {
    pub stake: i128,
    pub payout: i128,
}

#[derive(Event, Clone, Debug)]
pub struct TapEvent {
    #[topic]
    pub player: ContractAddress,
    pub column: u64,
    pub row: u64,
    pub stake: i128,
    pub payout: i128,
}

/// Where the totals go.
#[contract_type]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Book {
    pub port: Address<FlybyPortClient>,
    /// The market's contract on Stellar.
    pub home: StellarAddress,
}

/// Of every tap settled since the market was made.
#[contract_type]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Totals {
    pub taps: i128,
    pub staked: i128,
    /// Payouts of wins, and stakes given back.
    pub paid: i128,
    /// The tokens in this contract: the pool, and the stakes of open taps.
    pub held: i128,
    /// What all open taps would get if every one of them won.
    pub owed: i128,
    /// When the market was made, in Unix seconds.
    pub since: u64,
}

/// The prices of the seconds from `from` up to and without `until`.
struct Proof {
    from: u64,
    until: u64,
    /// The SHA-256 of each second's lowest and highest price, eight bytes each, and zeros for a second without one.
    prices: [u8; 32],
    /// The lowest and the highest of them, or zeros if there was none.
    ends: [u64; 2],
}

/// The bytes that go to Stellar.
fn encode(totals: &Totals, proof: &Proof) -> [u8; 152] {
    let mut bytes = [0; 152];
    let sums = [
        totals.taps,
        totals.staked,
        totals.paid,
        totals.held,
        totals.owed,
    ];
    for (place, n) in bytes.chunks_mut(16).zip(sums) {
        place.copy_from_slice(&n.to_be_bytes());
    }
    let seconds = [totals.since, proof.from, proof.until];
    for (place, n) in bytes[80..].chunks_mut(8).zip(seconds) {
        place.copy_from_slice(&n.to_be_bytes());
    }
    bytes[104..136].copy_from_slice(&proof.prices);
    for (place, n) in bytes[136..].chunks_mut(8).zip(proof.ends) {
        place.copy_from_slice(&n.to_be_bytes());
    }
    bytes
}

/// `paid` is the payout for a win, nothing for a loss, and the stake for a tap
/// that nothing touched while most of the column's prices are missing.
#[derive(Event, Clone, Debug)]
pub struct SettleEvent {
    #[topic]
    pub player: ContractAddress,
    pub column: u64,
    pub row: u64,
    pub stake: i128,
    pub paid: i128,
}

/// Part of the pool is set aside for this column until it closes.
#[derive(Event, Clone, Debug)]
pub struct OpenEvent {
    pub column: u64,
}

#[derive(Event, Clone, Debug)]
pub struct CloseEvent {
    pub column: u64,
}

#[thruput_sdk::storage]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Tapline {
    config: Value<Config>,
    free: Balance,
    /// The columns that are open.
    open: Map<u64, Value<bool>>,
    rooms: Map<u64, Balance>,
    /// What the pool lost to winners and won from losers, by hour.
    lost: Map<u64, Balance>,
    won: Map<u64, Balance>,
    taps: Map<u64, Map<u64, Map<ContractAddress, Value<Tap>>>>,
    /// What the pool may still lose to taps that are not settled: of all, and by column.
    risk: Balance,
    owing: Map<u64, Balance>,
    /// The column whose taps a place in `owing` is for.
    places: Map<u64, Value<u64>>,
    /// Every settlement adds to these, so any other write than an increase would make two in one block clash.
    settled: Balance,
    staked: Balance,
    /// The stakes of all taps, settled or not.
    placed: Balance,
    paid: Balance,
    since: Value<u64>,
    book: Value<Book>,
    /// The delegation of the record on Stellar, while it is here.
    record: Value<u64>,
    /// How many settled taps Stellar was told of. None once something else changed that it should know.
    told: Value<i128>,
    /// The second up to which prices were hashed for Stellar.
    proven: Value<u64>,
    /// The second in which the latest column ends that paid a tap while it ran. All who write it in one block write the same.
    early: Value<u64>,
}

fn starts(column: u64) -> u64 {
    column.saturating_mul(COLUMN * SECOND)
}

fn on_sale(config: &Config, column: u64, now: u64) -> bool {
    starts(column) >= now + config.lead * SECOND
}

/// What an open tap is known by to the token, with its player. A column has one tap of a player in a row.
fn tag(column: u64, row: u64) -> u64 {
    ensure(row <= u32::MAX as u64, TaplineError::NotOnSale);
    column << 32 | row
}

impl Tapline {
    fn owned(&self) -> Config {
        let config = self.config.get();
        ensure(get_caller() == config.owner, TaplineError::NotOwner);
        config
    }

    fn record(&self) -> Option<u64> {
        self.record.try_get().none_if_missing()
    }

    fn is_open(&self, column: u64) -> bool {
        self.open.at(&column).try_get().none_if_missing().is_some()
    }

    fn has_place(&self, column: u64) -> bool {
        let place = self.places.at(&(column % PLACES));
        place.try_get().none_if_missing() == Some(column)
    }

    fn proven(&self) -> u64 {
        self.proven.try_get().none_if_missing().unwrap_or(0)
    }

    /// Whether Stellar was told of every settled tap, but maybe not of all prices of its column.
    fn is_counted(&self) -> bool {
        self.told.try_get().none_if_missing() == Some(self.settled.get())
    }

    /// The end of the latest column that paid a tap before it was over.
    fn early(&self) -> u64 {
        self.early.try_get().none_if_missing().unwrap_or(0)
    }

    /// Hashes the prices from second `last` on, of `PROVEN` seconds at most. A second that is over does not change.
    fn prove(&mut self, last: u64) -> Proof {
        let feed = self.config.get().feed.client();
        let until = *get_block_timepoint() / SECOND;
        let from = last.max(until.saturating_sub(PROVEN));
        let mut bytes = Vec::with_capacity((until - from) as usize * 16);
        let mut ends: Option<[u64; 2]> = None;
        for second in from..until {
            let bar = feed.range(second, 1);
            if let Some(bar) = &bar {
                let [low, high] = ends.unwrap_or([bar.low, bar.high]);
                ends = Some([low.min(bar.low), high.max(bar.high)]);
            }
            let (low, high) = bar.map_or((0, 0), |bar| (bar.low, bar.high));
            bytes.extend_from_slice(&low.to_be_bytes());
            bytes.extend_from_slice(&high.to_be_bytes());
        }
        self.proven.set_exclusive(&until);
        Proof {
            from,
            until,
            prices: *sha256(&bytes),
            ends: ends.unwrap_or_default(),
        }
    }

    fn market(&self, config: &Config, now: u64) -> Option<odds::Market> {
        let feed = config.feed.client();
        let quote = feed.quote()?;
        let second = now / SECOND;
        let steady = now.saturating_sub(*quote.at) <= STALE
            && second >= quote.since.saturating_add(WARM_UP)
            && quote.fast.max(quote.slow) <= odds::FASTEST.saturating_mul(config.row);
        if !steady {
            return None;
        }
        let Range { low, high, .. } = feed.range(second.saturating_sub(4), 5)?;
        let then = odds::LOOKS.map(|back| {
            let then = second.saturating_sub(back);
            let near = NEAR.min(back / 2);
            // Only the two ends of a hole: to read each second of a long one takes longer than a block.
            let ends = || {
                let ends = [then.saturating_sub(near), then + near].map(|at| feed.range(at, 1));
                ends.into_iter().flatten().reduce(|a, b| Range {
                    low: a.low.min(b.low),
                    high: a.high.max(b.high),
                    complete: false,
                })
            };
            let bar = feed.range(then, 1).or_else(ends)?;
            Some(bar.low + (bar.high - bar.low) / 2)
        });
        Some(odds::Market {
            price: quote.price,
            fast: quote.fast,
            slow: quote.slow,
            low,
            high,
            then,
        })
    }

    fn pays(
        config: &Config,
        market: &odds::Market,
        column: u64,
        row: u64,
        now: u64,
    ) -> Option<u32> {
        let starts = starts(column);
        let wait = starts.checked_sub(now)? / MS;
        odds::multiplier(
            market,
            starts / SECOND,
            wait,
            row.checked_mul(config.row)?,
            config.row,
            config.more,
        )
    }
}

#[contract(throws = TaplineError, emits(OpenEvent, CloseEvent, TapEvent, SettleEvent))]
impl Tapline {
    pub fn initialize(
        &mut self,
        owner: &ContractAddress,
        token: &Address<ERC20Client>,
        feed: &Address<FlybyFeedClient>,
        row: u64,
        more: u64,
        lead: u64,
        least_stake: i128,
    ) {
        ensure(
            self.config.try_get().none_if_missing().is_none(),
            TaplineError::AlreadyInitialized,
        );
        ensure(
            row > 0
                && more <= MOST_MORE
                && (1..COLUMN * COLUMNS).contains(&lead)
                && least_stake > 0,
            TaplineError::BadAmount,
        );
        self.config.set_exclusive(&Config {
            owner: *owner,
            token: *token,
            feed: *feed,
            row,
            more,
            lead,
            least_stake,
        });
        self.since.set(&(*get_block_timepoint() / SECOND));
    }

    pub fn config(&self) -> Config {
        self.config.get()
    }

    /// Pool tokens not set aside for any column or tap.
    pub fn free(&self) -> i128 {
        self.free.get()
    }

    /// What may still be lost in a column, or none if it is not open.
    pub fn room(&self, column: u64) -> Option<i128> {
        self.is_open(column).then(|| self.rooms.at(&column).get())
    }

    pub fn tap_of(&self, column: u64, row: u64, player: &ContractAddress) -> Option<Tap> {
        let column = self.taps.at(&column);
        let row = column.at(&row);
        row.at(player).try_get().none_if_missing()
    }

    /// Hundredths paid per unit staked, row by row within each column.
    /// Zero for a box that is not on sale.
    pub fn board(&self, column: u64, columns: u32, row: u64, rows: u32) -> Vec<u32> {
        let config = self.config.get();
        let now = *get_block_timepoint();
        let market = self.market(&config, now);
        let mut board = Vec::new();
        for column in column..column.saturating_add(columns as u64) {
            let open = on_sale(&config, column, now) && self.is_open(column);
            for row in row..row.saturating_add(rows as u64) {
                let pays = market
                    .as_ref()
                    .filter(|_| open)
                    .and_then(|market| Self::pays(&config, market, column, row, now));
                board.push(pays.unwrap_or(0));
            }
        }
        board
    }

    pub fn fund(&mut self, amount: i128) {
        let config = self.owned();
        ensure(amount > 0, TaplineError::BadAmount);
        self.free.increase(amount);
        self.told.delete_exclusive();
        config
            .token
            .client()
            .transfer_from(&get_caller(), &get_current_address(), amount);
    }

    pub fn withdraw(&mut self, amount: i128) {
        let config = self.owned();
        ensure(amount > 0, TaplineError::BadAmount);
        self.free
            .try_decrease(amount)
            .or_throw(TaplineError::PoolTooSmall);
        self.told.delete_exclusive();
        config.token.client().transfer(&config.owner, amount);
    }

    /// Sets aside what a column may lose, so taps on it can start. Anyone may
    /// call this.
    pub fn open(&mut self, column: u64) {
        let now = *get_block_timepoint();
        ensure(
            on_sale(&self.config.get(), column, now) && column <= now / (COLUMN * SECOND) + COLUMNS,
            TaplineError::ColumnClosed,
        );
        ensure(odds::is_sold(column * COLUMN), TaplineError::ColumnClosed);
        ensure(!self.is_open(column), TaplineError::ColumnAlreadyOpen);
        let free = self.free.get();
        let hour = now / HOUR;
        let down: i128 = (hour.saturating_sub(1)..=hour)
            .map(|hour| self.lost.at(&hour).get() - self.won.at(&hour).get())
            .sum();
        // Taps that nobody settles may all have won.
        let current = now / (COLUMN * SECOND);
        let soon: i128 = (current.saturating_sub(LATE)..=current + COLUMNS)
            .filter(|column| self.has_place(*column))
            .map(|column| self.owing.at(&(column % PLACES)).get())
            .sum();
        let overdue = (self.risk.get() - soon).max(0);
        ensure(down + overdue <= free / BRAKE, TaplineError::LosingFast);
        let room = free / ROOM;
        ensure(room >= SHARE, TaplineError::PoolTooSmall);
        self.free
            .try_decrease(room)
            .or_throw(TaplineError::PoolTooSmall);
        self.open.at_mut(&column).set_exclusive(&true);
        self.rooms.at_mut(&column).increase(room);
        self.places
            .at_mut(&(column % PLACES))
            .set_exclusive(&column);
        self.owing.at_mut(&(column % PLACES)).delete_exclusive();
        log_event(&OpenEvent { column });
    }

    /// Gives a column's unused room back to the pool once taps on it have
    /// ended. Anyone may call this.
    pub fn close(&mut self, column: u64) {
        ensure(
            !on_sale(&self.config.get(), column, *get_block_timepoint()),
            TaplineError::TooEarly,
        );
        ensure(self.is_open(column), TaplineError::ColumnClosed);
        let room = self.rooms.at(&column).get();
        self.open.at_mut(&column).delete_exclusive();
        self.rooms.at_mut(&column).delete_exclusive();
        self.free.increase(room);
        log_event(&CloseEvent { column });
    }

    /// Stakes on a box, if it still pays at least `least` hundredths.
    pub fn tap(&mut self, column: u64, row: u64, stake: i128, least: u32) {
        let config = self.config.get();
        let now = *get_block_timepoint();
        let player = get_caller();
        ensure(stake >= config.least_stake, TaplineError::StakeTooSmall);
        ensure(
            on_sale(&config, column, now) && self.is_open(column),
            TaplineError::ColumnClosed,
        );
        let market = self.market(&config, now).or_throw(TaplineError::Paused);
        let pays = Self::pays(&config, &market, column, row, now).or_throw(TaplineError::NotOnSale);
        ensure(pays >= least, TaplineError::OddsMoved);
        let payout = stake
            .checked_mul(pays as i128)
            .or_throw(TaplineError::StakeTooLarge)
            / 100;
        let room = self.rooms.at(&column).get();
        ensure(payout - stake <= room / SHARE, TaplineError::StakeTooLarge);

        // Taps in one block all see the same room. The engine checks their
        // sum when the block commits and drops any that do not fit.
        self.rooms
            .at_mut(&column)
            .try_decrease(payout - stake)
            .or_throw(TaplineError::ColumnFull);
        ensure(
            self.tap_of(column, row, &player).is_none(),
            TaplineError::AlreadyTapped,
        );
        let mut taps = self.taps.at_mut(&column);
        let mut taps = taps.at_mut(&row);
        taps.at_mut(&player).set_exclusive(&Tap { stake, payout });
        self.risk.increase(payout - stake);
        self.placed.lazy_increase(stake);
        self.owing
            .at_mut(&(column % PLACES))
            .increase(payout - stake);
        config
            .token
            .client()
            .transfer_from(&player, &get_current_address(), stake);
        // Its stake and not what it may win, which is still nobody's word.
        FlybyTokenClient::new(&config.token).hold_for(tag(column, row), &player, stake);
        log_event(&TapEvent {
            player,
            column,
            row,
            stake,
            payout,
        });
    }

    /// Pays a tap as soon as a price touched its box, or closes it once its
    /// column is over. Anyone may call this for anyone.
    ///
    /// A touch is never taken back, so it can be paid at once. A second without
    /// a price holds none, and with too few prices the others get their stake back.
    pub fn settle(&mut self, column: u64, row: u64, player: &ContractAddress) {
        let config = self.config.get();
        let now = *get_block_timepoint();
        let Tap { stake, payout } = self
            .tap_of(column, row, player)
            .or_throw(TaplineError::NoTap);
        let low = row * config.row;
        let from = column * COLUMN;
        let feed = config.feed.client();
        let (mut seen, mut hit) = (0, false);
        for bar in (from..from + COLUMN).filter_map(|second| feed.range(second, 1)) {
            seen += 1;
            hit |= bar.high >= low && bar.low < low + config.row;
        }
        let is_over = now >= starts(column + 1);
        ensure(hit || is_over, TaplineError::TooEarly);
        if !is_over {
            self.early.set(&(from + COLUMN));
        }
        let paid = if hit {
            payout
        } else if seen < ENOUGH {
            stake
        } else {
            0
        };
        let mut taps = self.taps.at_mut(&column);
        let mut taps = taps.at_mut(&row);
        taps.at_mut(player).delete_exclusive();
        self.risk
            .try_decrease(payout - stake)
            .or_throw(TaplineError::NoTap);
        if self.has_place(column) {
            self.owing
                .at_mut(&(column % PLACES))
                .try_decrease(payout - stake)
                .or_throw(TaplineError::NoTap);
        }
        if paid < payout {
            self.free.increase(payout - paid);
        }
        let hour = now / HOUR;
        if paid > stake {
            self.lost.at_mut(&hour).lazy_increase(paid - stake);
        } else {
            self.won.at_mut(&hour).lazy_increase(stake - paid);
        }
        self.settled.lazy_increase(1);
        self.staked.lazy_increase(stake);
        if paid > 0 {
            self.paid.lazy_increase(paid);
            config.token.client().transfer(player, paid);
        }
        FlybyTokenClient::new(&config.token).hold_for(tag(column, row), player, 0);
        log_event(&SettleEvent {
            player: *player,
            column,
            row,
            stake,
            paid,
        });
    }

    pub fn totals(&self) -> Totals {
        let token = self.config.get().token;
        let staked = self.staked.get();
        Totals {
            taps: self.settled.get(),
            staked,
            paid: self.paid.get(),
            held: token.client().get_balance_of(&get_current_address()),
            owed: self.risk.get() + self.placed.get() - staked,
            since: self.since.get(),
        }
    }

    /// Names the contract on Stellar that keeps the totals.
    pub fn keep(&mut self, book: &Book) {
        self.owned();
        self.book.set_exclusive(book);
    }

    /// Tells anyone where to read the totals on Stellar.
    pub fn book(&self) -> Option<Book> {
        self.book.try_get().none_if_missing()
    }

    /// Whether Stellar was told everything: no tap was settled since the last
    /// report, the owner moved no money, and the prices of every column that
    /// paid a tap were hashed to its end.
    pub fn is_told(&self) -> bool {
        self.is_counted() && self.early() <= self.proven()
    }

    /// Writes the totals and a hash of the latest prices to Stellar, unless they are told. The contract there checks
    /// them before it takes them over. Anyone may call this.
    pub fn report(&mut self) {
        let record = self.record().or_throw(TaplineError::WrongRecord);
        // With only prices left to tell, it waits for the end of their column.
        let is_running = *get_block_timepoint() / SECOND < self.early();
        if self.is_told() || (self.is_counted() && is_running) {
            return;
        }
        let totals = self.totals();
        self.told.set_exclusive(&totals.taps);
        let Book { port, home } = self.book.get();
        let proof = self.prove(self.proven());
        let bytes = encode(&totals, &proof);
        let state = bytes.as_slice().try_into().ok();
        let data = bytes.as_slice().try_into().ok();
        let port = port.client();
        port.commit(record, state.or_throw(TaplineError::WrongRecord));
        port.act(record, &home, data.or_throw(TaplineError::WrongRecord));
    }
}

#[contract]
impl FlybyApp for Tapline {
    /// What Stellar has is older than the totals here, so it is not read.
    fn flyby_receive(
        &mut self,
        delegation: u64,
        app: &StellarAddress,
        _key: Key,
        _state: State,
        _data: Data,
    ) {
        let book = self.book().or_throw(TaplineError::NotAllowed);
        ensure(book.port == get_caller(), TaplineError::NotAllowed);
        ensure(*app == book.home, TaplineError::Stranger);
        ensure(self.record().is_none(), TaplineError::WrongRecord);
        self.record.set_exclusive(&delegation);
        // Stellar may have taken the record back without the last commit.
        self.told.delete_exclusive();
        self.proven.delete_exclusive();
    }

    /// The market goes on without its record.
    fn flyby_release(&mut self, delegation: u64) {
        let port = self.book().or_throw(TaplineError::NotAllowed).port;
        ensure(
            get_caller() == port.client().operator(),
            TaplineError::NotAllowed,
        );
        ensure(self.record() == Some(delegation), TaplineError::WrongRecord);
        self.record.delete_exclusive();
        // Stellar may refuse a report that is on its way beside this, so its prices are hashed again.
        let bytes = encode(&self.totals(), &self.prove(0));
        let state = bytes.as_slice().try_into().ok();
        port.client()
            .release(delegation, state.or_throw(TaplineError::WrongRecord));
    }
}
