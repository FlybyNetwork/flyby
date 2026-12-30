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
/// A column can lose at most this part of the free pool to boxes above the price as they are tapped, and as much to the others.
/// A push one way wins no more than that, but both if the price also goes there and back, with however many accounts.
const ROOM: i128 = 40;
/// Of what is left of it, one player's taps can win at most this part, so there is always some for the others.
const SHARE: i128 = 4;
/// No column opens while the pool is down more than this part of what is free,
/// counted over this clock hour and the one before.
const BRAKE: i128 = 10;
const HOUR: u64 = 3600 * SECOND;
/// Columns that may be over for a moment with taps on them that nobody settled yet.
const LATE: u64 = 2;
/// A column stays open while taps on it are not decided, as they count by its room. But not for longer than this.
const HELD: u64 = HOUR;
/// Two columns this far apart share a place in `owing`. The later one takes it over when it opens.
const PLACES: u64 = 64;
/// A stake that no price touched is lost only if this many of its column's seconds have one.
const ENOUGH: usize = 3;
/// A tap counts at the first price that was seen this long after it or later, so nobody gains by offers that are not in
/// it yet. When it was posted says too little: it may be made of offers from before the tap.
pub const WAIT: u64 = 50 * MS;
/// If none came in this time, the stake goes back. No column starts before that, as `lead` is a second or more.
pub const PATIENCE: u64 = SECOND;
/// A tap can pay more than at the odds it came at only if it is decided this soon, and before its column starts. Whoever could
/// wait and see where the price goes would first decide the tap that wins, and give it what the room leaves.
pub const RAISED: u64 = 2 * SECOND;
/// The most that a tap can ask of its odds, in hundredths of those it comes at: it is refused if it asks for more. Else it would
/// count mainly when they rose.
pub const KEPT_ODDS: u32 = 80;
/// So many taps of one player's wait on a box at once. Each new one is written where they are decided, so without an end
/// to them a player could hold that up.
pub const WAITS: usize = 4;
/// The feed keeps prices for a week, and a tap that nobody settled in this many seconds gets its stake back. Later some of
/// its column's would be gone.
pub const KEPT: u64 = 600_000;
/// The most seconds whose prices one report hashes.
pub const PROVEN: u64 = 120;
/// The most that `more` can be: with it a box is asked twice its chance. And `thin`: a tenth of a sure thing.
const MOST_MORE: u64 = 1000;
/// All of `lean`.
const MOST_LEAN: u64 = 100;
/// With all of `near`, a likelier box still never pays more than a less likely one.
const MOST_NEAR: u64 = 500;
/// And `likely`, or most boxes that it is for would pay too little to be sold.
const MOST_LIKELY: u64 = 25;

#[contract_exception]
pub enum TaplineError {
    AlreadyInitialized = 1,
    NotOwner = 2,
    BadAmount = 3,
    /// The price is stale, or too new to judge.
    Paused = 4,
    ColumnClosed = 5,
    ColumnAlreadyOpen = 6,
    /// The box is almost certain to win or to lose.
    NotOnSale = 7,
    /// As many of the player's taps wait on the box as may.
    TooMany = 8,
    StakeTooSmall = 9,
    StakeTooLarge = 10,
    /// The box pays too little now for what its player asks at least, see `KEPT_ODDS`.
    OddsMoved = 11,
    /// One bet would pay more than the market pays for one.
    BetTooLarge = 12,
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

/// What a market asks beyond the odds' own margin.
#[contract_type]
#[derive(Clone, Copy, Debug)]
pub struct Share {
    /// In thousandths of a box's chance: all of it for one that hardly ever wins, nothing for one that always does.
    /// See `odds::margin`.
    pub more: u64,
    /// For every box alike, in ten thousandths of a sure thing. It weighs most on long shots, whose chance is known least.
    pub thin: u64,
    /// How much of `lean` counts, in hundredths.
    pub lean: u64,
    /// In thousandths of a box's chance: all of it for one that wins one time in three, and next to nothing for one that
    /// hardly ever wins or always does.
    pub near: u64,
    /// A box that would pay less than twice the stake pays so many hundredths less of that.
    pub likely: u64,
    /// Asked on top of `thin` in the first minute of an hour and a half hour, for each time that prices move harder then.
    pub jumpy: u64,
    /// The most hundredths that a box pays. `odds::MOST` at most, or half of that for columns that start within `odds::SOON`.
    pub most: u64,
    /// While the fast or the slow average is more than this, in millionths of the price, all boxes pay `cut` hundredths less.
    pub wild: u64,
    pub cut: u64,
    /// And so many hundredths less while the markets that the price is made from are far apart.
    pub apart: u64,
}

#[contract_type]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Config {
    pub owner: ContractAddress,
    pub token: Address<ERC20Client>,
    pub feed: Address<FlybyFeedClient>,
    /// The least height of a row, in the feed's price units. Each column has its own, by how the price moves.
    pub row: u64,
    pub share: Share,
    /// While the slow average is more than this, in millionths of the price, nothing is sold at all.
    pub wildest: u64,
    /// A column takes no taps in this many seconds before it starts.
    pub lead: u64,
    pub least_stake: i128,
    /// What one player's taps on one box pay together at most.
    pub most_payout: i128,
}

/// All that a player tapped on one box.
#[contract_type]
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Tap {
    /// Of all that counts.
    pub stake: i128,
    /// What that pays if the price touches the box.
    pub payout: i128,
    /// Of its row, which begins at the price `row * height`.
    pub height: u64,
    /// What is not decided yet, oldest first.
    pub waits: Vec<Wait>,
}

/// A tap that is not decided yet. Nothing that anyone does later changes it.
#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Wait {
    pub stake: i128,
    /// What it pays at the odds that it came at. That much is set aside for it.
    pub payout: i128,
    /// The least odds that it counts at, in hundredths, as its player asked.
    pub least: u32,
    pub came: u64,
    /// Whether its box was above the price, so whose room it has.
    pub is_above: bool,
}

/// Where a tap is.
#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Place {
    pub column: u64,
    pub row: u64,
    pub player: ContractAddress,
}

/// A tap came, and waits to be decided.
#[derive(Event, Clone, Debug)]
pub struct TapEvent {
    #[topic]
    pub player: ContractAddress,
    pub column: u64,
    pub row: u64,
    pub stake: i128,
    pub height: u64,
}

/// What came was decided, and counts. `stake` and `payout` are of all that its player has on the box now.
#[derive(Event, Clone, Debug)]
pub struct LandEvent {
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
    /// Payouts of wins, and stakes that came back as too few prices did.
    pub paid: i128,
    /// Stakes that never counted and went back. They are in none of the three above.
    pub back: i128,
    /// The tokens in this contract: the pool, and the stakes of open taps.
    pub held: i128,
    /// What all open taps would get if every one of them won, those that are not decided yet at the odds they came at.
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
/// that does not count, or that nothing touched while most of the column's prices are missing.
#[derive(Event, Clone, Debug)]
pub struct SettleEvent {
    #[topic]
    pub player: ContractAddress,
    pub column: u64,
    pub row: u64,
    pub stake: i128,
    pub paid: i128,
    pub height: u64,
    /// Whether it was a bet. What was turned down never was one, and its stake is back; what counted before is still there.
    pub counted: bool,
}

/// A column on the board.
#[contract_type]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Line {
    /// Of its rows, or zero if it is not open.
    pub height: u64,
    /// The lowest of the rows below.
    pub row: u64,
    /// Hundredths paid per unit staked, row by row, and zero for a box that is not on sale.
    pub pays: Vec<u32>,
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
    /// The height of the rows of each column that is open.
    open: Map<u64, Value<u64>>,
    /// That of the column opened last.
    height: Value<u64>,
    /// By column, and whether it is for boxes above the price.
    rooms: Map<u64, Map<bool, Balance>>,
    /// How many taps on a column that is open are not decided.
    undecided: Map<u64, Balance>,
    /// See `limit`.
    limit: Value<i128>,
    /// What the pool lost to winners and won from losers, by hour.
    lost: Map<u64, Balance>,
    won: Map<u64, Balance>,
    taps: Map<u64, Map<u64, Map<ContractAddress, Value<Tap>>>>,
    /// What a player's taps may win, by side and place, and the column that a place is for. As many columns are on sale at once as
    /// there are places, and a later one takes over.
    wins: Map<ContractAddress, Map<bool, Map<u64, Balance>>>,
    winning: Map<ContractAddress, Map<bool, Map<u64, Value<u64>>>>,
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
    back: Balance,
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

fn add(sum: &mut Balance, more: i128) {
    if more > 0 {
        sum.lazy_increase(more);
    } else {
        sum.lazy_decrease(-more);
    }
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

    /// The height of a column's rows, if it is open.
    fn height(&self, column: u64) -> Option<u64> {
        self.open.at(&column).try_get().none_if_missing()
    }

    /// The height for a column that opens now. It stays, whatever the price does later.
    fn next_height(&self, config: &Config) -> u64 {
        let had = self.height.try_get().none_if_missing();
        let slow = config.feed.client().quote().map(|quote| quote.slow);
        slow.map_or(had.unwrap_or(config.row), |slow| {
            odds::height(slow, config.row, had)
        })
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

    /// The market now. None while the last price is old.
    fn market(&self, config: &Config, now: u64) -> Option<odds::Market> {
        let feed = config.feed.client();
        let quote = feed.quote()?;
        let is_fresh = now.saturating_sub(*quote.at) <= STALE;
        let range = is_fresh.then(|| feed.range((now / SECOND).saturating_sub(4), 5))??;
        let last = Self::moment(config, *quote.at);
        let moment = Moment {
            quote,
            low: range.low,
            high: range.high,
            apart: last.is_some_and(|last| last.apart),
            seen: last.map_or(0, |last| last.seen),
        };
        self.market_at(config, &moment, now / SECOND)
    }

    /// The first price at `at` or later, if it came.
    fn moment(config: &Config, at: u64) -> Option<Moment> {
        FlybyMomentsClient::new(&config.feed).first(at)
    }

    /// The first price that was seen at `at` or later, if it came.
    fn fresh(config: &Config, at: u64) -> Option<Moment> {
        FlybyMomentsClient::new(&config.feed).seen_since(at)
    }

    /// Whether the feed forgot the first price that was seen at `at` or later, when it knows none: its last one is such a
    /// price. When that was posted says nothing, as it may be made of offers from before `at`.
    fn is_gone(config: &Config, at: u64) -> bool {
        let last = config.feed.client().quote();
        let last = last.and_then(|last| Self::moment(config, *last.at));
        last.is_some_and(|last| last.seen >= at)
    }

    /// The market when a price came. It's the same whenever it is asked for: the seconds before that are over.
    fn market_then(&self, config: &Config, moment: &Moment) -> Option<odds::Market> {
        let second = *moment.quote.at / SECOND;
        let before = config.feed.client().range(second.saturating_sub(4), 4);
        let low = before.map_or(moment.low, |range| range.low.min(moment.low));
        let high = before.map_or(moment.high, |range| range.high.max(moment.high));
        self.market_at(
            config,
            &Moment {
                low,
                high,
                ..*moment
            },
            second,
        )
    }

    /// With the lowest and the highest price of the last five seconds in `moment`. None if prices are too new or too wild to judge.
    fn market_at(&self, config: &Config, moment: &Moment, second: u64) -> Option<odds::Market> {
        let feed = config.feed.client();
        let quote = &moment.quote;
        let is_known = second >= quote.since.saturating_add(WARM_UP);
        if !is_known || odds::is_wild(quote.slow, quote.price, config.wildest) {
            return None;
        }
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
            low: moment.low,
            high: moment.high,
            then,
            apart: moment.apart,
        })
    }

    fn payout(stake: i128, pays: u32) -> Option<i128> {
        Some(stake.checked_mul(pays as i128)? / 100)
    }

    fn has_wins(&self, player: &ContractAddress, is_above: bool, column: u64) -> bool {
        let winning = self.winning.at(player);
        let winning = winning.at(&is_above);
        let place = winning.at(&(column % COLUMNS));
        place.try_get().none_if_missing() == Some(column)
    }

    /// What a player's taps may win on one side of a column.
    fn won(&self, player: &ContractAddress, is_above: bool, column: u64) -> i128 {
        if !self.has_wins(player, is_above, column) {
            return 0;
        }
        let wins = self.wins.at(player);
        let wins = wins.at(&is_above);
        wins.at(&(column % COLUMNS)).get()
    }

    /// Has all calls in one block clash that take of a player's part on one side of a column. None would see what another took.
    fn claim(&mut self, player: &ContractAddress, is_above: bool, column: u64) {
        let mut winning = self.winning.at_mut(player);
        let mut winning = winning.at_mut(&is_above);
        winning.at_mut(&(column % COLUMNS)).set_exclusive(&column);
    }

    /// Sets `more` aside for what a tap may win, or gives some of it back. By sums that any number of calls in one block can add
    /// to: a player's next taps must not hold up the decision of those before.
    fn set_aside(&mut self, player: &ContractAddress, is_above: bool, column: u64, more: i128) {
        if self.height(column).is_some() {
            let mut rooms = self.rooms.at_mut(&column);
            let mut room = rooms.at_mut(&is_above);
            // The engine checks the sum of what is taken in one block when it commits, and drops any that do not fit.
            if more > 0 {
                room.decrease(more);
            } else {
                room.lazy_increase(-more);
            }
        } else {
            self.free.lazy_increase(-more);
        }
        add(&mut self.risk, more);
        if self.has_place(column) {
            add(&mut self.owing.at_mut(&(column % PLACES)), more);
        }
        if self.has_wins(player, is_above, column) {
            let mut wins = self.wins.at_mut(player);
            let mut wins = wins.at_mut(&is_above);
            add(&mut wins.at_mut(&(column % COLUMNS)), more);
        }
    }

    /// What a tap that waited pays by the price it was to wait for, whenever that is asked: at the odds of then, unless they
    /// are under the least its player takes. What is set aside for it is always there. If the odds rose, it pays as much
    /// more as the column's room, its player's part of that and the most for a box leave, but nothing if this is asked too late,
    /// see `RAISED`. None if the stake goes back.
    fn decide(
        &mut self,
        config: &Config,
        market: Option<(u64, odds::Market)>,
        place: &Place,
        tap: &Tap,
        wait: &Wait,
        now: u64,
    ) -> Option<i128> {
        let Place {
            column,
            row,
            ref player,
        } = *place;
        let counts = |pays| {
            let payout = Self::payout(wait.stake, pays)?;
            (pays >= wait.least && payout >= wait.stake).then_some(payout)
        };
        let pays = market.and_then(|(at, market)| {
            let sold = starts(column).saturating_sub(wait.came) / MS;
            Self::pays(config, &market, column, row, tap.height, at, Some(sold))
        });
        let payout = pays.and_then(counts).map(|payout| {
            let paid: i128 = tap.waits.iter().map(|wait| wait.payout).sum();
            let rooms = self.rooms.at(&column);
            // Without its player's sum there, nobody could tell how much of their part is left.
            let has_part =
                self.height(column).is_some() && self.has_wins(player, wait.is_above, column);
            let room = has_part.then(|| rooms.at(&wait.is_above).get());
            let part = room.unwrap_or(0) / SHARE - self.won(player, wait.is_above, column);
            let more = part.min(config.most_payout - tap.payout - wait.payout - paid);
            let is_late = now >= starts(column).min(wait.came + RAISED);
            payout.min(wait.payout + if is_late { 0 } else { more.max(0) })
        });
        if payout.is_some_and(|payout| payout > wait.payout) {
            self.claim(player, wait.is_above, column);
        }
        let ends_at = payout.unwrap_or(wait.stake);
        self.set_aside(player, wait.is_above, column, ends_at - wait.payout);
        payout
    }

    /// Decides those of a player's taps on a box whose price came, oldest first, and gives back the stakes of those that no price
    /// came for in time. `known` is the market by the last price that was looked up here.
    fn decide_due(
        &mut self,
        config: &Config,
        place: &Place,
        now: u64,
        known: &mut Option<(u64, Option<odds::Market>)>,
    ) {
        let Place {
            column,
            row,
            player,
        } = *place;
        let Some(mut tap) = self.tap_of(column, row, &player) else {
            return;
        };
        let (mut decided, mut back) = (0, 0);
        while let Some(wait) = tap.waits.first().copied() {
            let [due, end] = [WAIT, PATIENCE].map(|after| wait.came + after);
            let moment = (now >= due).then(|| Self::fresh(config, due)).flatten();
            if moment.is_none() && now < end {
                break;
            }
            let market = moment
                .filter(|moment| *moment.quote.at < end)
                .and_then(|moment| {
                    let at = *moment.quote.at;
                    let market = known
                        .filter(|(seen, _)| *seen == moment.seen)
                        .map_or_else(|| self.market_then(config, &moment), |(_, market)| market);
                    *known = Some((moment.seen, market));
                    market.map(|market| (at, market))
                });
            tap.waits.remove(0);
            decided += 1;
            // With the stake back for a miss, a player would have only the hits decided in time.
            let payout = if moment.is_none() && Self::is_gone(config, due) {
                self.set_aside(&player, wait.is_above, column, wait.stake - wait.payout);
                Some(wait.stake)
            } else {
                self.decide(config, market, place, &tap, &wait, now)
            };
            if let Some(payout) = payout {
                tap.stake += wait.stake;
                tap.payout += payout;
                log_event(&LandEvent {
                    player,
                    column,
                    row,
                    stake: tap.stake,
                    payout: tap.payout,
                });
            } else {
                back += wait.stake;
                log_event(&SettleEvent {
                    player,
                    column,
                    row,
                    stake: wait.stake,
                    paid: wait.stake,
                    height: tap.height,
                    counted: false,
                });
            }
        }
        if decided == 0 {
            return;
        }
        if self.height(column).is_some() {
            self.undecided.at_mut(&column).lazy_decrease(decided);
        }
        let left = tap.stake + tap.waits.iter().map(|wait| wait.stake).sum::<i128>();
        let mut taps = self.taps.at_mut(&column);
        let mut taps = taps.at_mut(&row);
        let mut has = taps.at_mut(&player);
        if left > 0 {
            has.set_exclusive(&tap);
        } else {
            has.delete_exclusive();
        }
        if back > 0 {
            self.back.lazy_increase(back);
            self.told.delete();
            config.token.client().transfer(&player, back);
            FlybyTokenClient::new(&config.token).hold_for(tag(column, row), &player, left);
        }
    }

    /// Ends all that counts of a tap with what it gets.
    fn finish(&mut self, config: &Config, place: &Place, tap: &Tap, paid: i128) {
        let Place {
            column,
            row,
            player,
        } = place;
        let Tap {
            stake,
            payout,
            height,
            ..
        } = *tap;
        let mut taps = self.taps.at_mut(column);
        let mut taps = taps.at_mut(row);
        taps.at_mut(player).delete_exclusive();
        self.risk
            .try_decrease(payout - stake)
            .or_throw(TaplineError::NoTap);
        if self.has_place(*column) {
            self.owing
                .at_mut(&(column % PLACES))
                .try_decrease(payout - stake)
                .or_throw(TaplineError::NoTap);
        }
        if paid < payout {
            self.free.increase(payout - paid);
        }
        let hour = *get_block_timepoint() / HOUR;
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
        FlybyTokenClient::new(&config.token).hold_for(tag(*column, *row), player, 0);
        log_event(&SettleEvent {
            player: *player,
            column: *column,
            row: *row,
            stake,
            paid,
            height,
            counted: true,
        });
    }

    /// The odds of a box at a moment. For a tap that was `sold` so many milliseconds before its column, those that it lands at.
    fn pays(
        config: &Config,
        market: &odds::Market,
        column: u64,
        row: u64,
        height: u64,
        now: u64,
        sold: Option<u64>,
    ) -> Option<u32> {
        let starts = starts(column);
        let wait = starts.checked_sub(now)? / MS;
        let share = config.share;
        let (low, starts) = (row.checked_mul(height)?, starts / SECOND);
        match sold {
            Some(sold) => odds::landing(market, starts, wait, sold, low, height, share),
            None => odds::multiplier(market, starts, wait, low, height, share),
        }
    }
}

#[contract(throws = TaplineError, emits(OpenEvent, CloseEvent, TapEvent, LandEvent, SettleEvent))]
impl Tapline {
    pub fn initialize(
        &mut self,
        owner: &ContractAddress,
        token: &Address<ERC20Client>,
        feed: &Address<FlybyFeedClient>,
        row: u64,
        share: Share,
        wildest: u64,
        lead: u64,
        least_stake: i128,
        most_payout: i128,
    ) {
        ensure(
            self.config.try_get().none_if_missing().is_none(),
            TaplineError::AlreadyInitialized,
        );
        ensure(
            row > 0
                && share.more <= MOST_MORE
                && share.thin <= MOST_MORE
                && share.lean <= MOST_LEAN
                && share.near <= MOST_NEAR
                && share.likely <= MOST_LIKELY
                && share.jumpy <= MOST_MORE
                && (odds::LEAST..=odds::MOST).contains(&share.most)
                && share.wild > 0
                && share.cut.saturating_add(share.apart) < 100
                && share.wild <= wildest
                // Odds that aren't cut have no line of their own.
                && (share.cut == 0) == (share.wild == wildest)
                && (1..COLUMN * COLUMNS).contains(&lead)
                && least_stake > 0
                && most_payout > least_stake,
            TaplineError::BadAmount,
        );
        self.config.set_exclusive(&Config {
            owner: *owner,
            token: *token,
            feed: *feed,
            row,
            share,
            wildest,
            lead,
            least_stake,
            most_payout,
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

    /// What may still be lost in a column to boxes above the price, or to the others. None if it is not open.
    pub fn room(&self, column: u64, is_above: bool) -> Option<i128> {
        let rooms = self.rooms.at(&column);
        self.height(column).map(|_| rooms.at(&is_above).get())
    }

    pub fn tap_of(&self, column: u64, row: u64, player: &ContractAddress) -> Option<Tap> {
        let column = self.taps.at(&column);
        let row = column.at(&row);
        row.at(player).try_get().none_if_missing()
    }

    /// Columns from `column` on, each with as many rows around the price `middle`.
    pub fn board(&self, column: u64, columns: u32, middle: u64, rows: u32) -> Vec<Line> {
        let config = self.config.get();
        let now = *get_block_timepoint();
        let market = self.market(&config, now);
        let line = |column| {
            let height = self.height(column).unwrap_or(0);
            let half = (rows / 2) as u64;
            let row = (middle.checked_div(height).unwrap_or(0) + 1).saturating_sub(half);
            let market = market
                .as_ref()
                .filter(|_| height > 0 && on_sale(&config, column, now));
            let pays = |row| Self::pays(&config, market?, column, row, height, now, None);
            let rows = row..row.saturating_add(rows as u64);
            Line {
                height,
                row,
                pays: rows.map(|row| pays(row).unwrap_or(0)).collect(),
            }
        };
        (column..column.saturating_add(columns as u64))
            .map(line)
            .collect()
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

    /// The most that a column opened from now on may lose on each side of the price, however full the pool is. It is for a price
    /// that costs less to push than its boxes could win.
    pub fn limit(&mut self, most: i128) {
        self.owned();
        ensure(most >= SHARE, TaplineError::BadAmount);
        self.limit.set_exclusive(&most);
    }

    /// None while only the pool's size counts.
    pub fn limited(&self) -> Option<i128> {
        self.limit.try_get().none_if_missing()
    }

    /// Sets aside what a column may lose, so taps on it can start. Anyone may
    /// call this.
    pub fn open(&mut self, column: u64) {
        let now = *get_block_timepoint();
        let config = self.config.get();
        ensure(
            on_sale(&config, column, now) && column <= now / (COLUMN * SECOND) + COLUMNS,
            TaplineError::ColumnClosed,
        );
        ensure(
            self.height(column).is_none(),
            TaplineError::ColumnAlreadyOpen,
        );
        let free = self.free.get();
        let hour = now / HOUR;
        let down: i128 = (hour.saturating_sub(1)..=hour)
            .map(|hour| self.lost.at(&hour).get() - self.won.at(&hour).get())
            .sum();
        // Taps that nobody settles, or not even decides, may all have won.
        let current = now / (COLUMN * SECOND);
        let soon: i128 = (current.saturating_sub(LATE)..=current + COLUMNS)
            .filter(|column| self.has_place(*column))
            .map(|column| self.owing.at(&(column % PLACES)).get())
            .sum();
        let overdue = (self.risk.get() - soon).max(0);
        ensure(down + overdue <= free / BRAKE, TaplineError::LosingFast);
        let room = (free / ROOM).min(self.limited().unwrap_or(i128::MAX));
        ensure(room >= SHARE, TaplineError::PoolTooSmall);
        self.free
            .try_decrease(2 * room)
            .or_throw(TaplineError::PoolTooSmall);
        let height = self.next_height(&config);
        if self.height.try_get().none_if_missing() != Some(height) {
            self.height.set_exclusive(&height);
        }
        self.open.at_mut(&column).set_exclusive(&height);
        for is_above in [false, true] {
            self.rooms.at_mut(&column).at_mut(&is_above).increase(room);
        }
        self.places
            .at_mut(&(column % PLACES))
            .set_exclusive(&column);
        self.owing.at_mut(&(column % PLACES)).delete_exclusive();
        log_event(&OpenEvent { column });
    }

    /// Gives a column's unused room back to the pool once taps on it have ended and all of them are decided. Anyone may call this.
    pub fn close(&mut self, column: u64) {
        let now = *get_block_timepoint();
        ensure(
            !on_sale(&self.config.get(), column, now.saturating_sub(PATIENCE)),
            TaplineError::TooEarly,
        );
        ensure(self.height(column).is_some(), TaplineError::ColumnClosed);
        ensure(
            self.undecided.at(&column).get() == 0 || now >= starts(column) + HELD,
            TaplineError::TooEarly,
        );
        self.open.at_mut(&column).delete_exclusive();
        self.undecided.at_mut(&column).delete_exclusive();
        for is_above in [false, true] {
            let mut rooms = self.rooms.at_mut(&column);
            let mut room = rooms.at_mut(&is_above);
            self.free.increase(room.get());
            room.delete_exclusive();
        }
        log_event(&CloseEvent { column });
    }

    /// Stakes on a box, or adds to what its player has there. The stake and what it may win are taken now, and it's a fixed order
    /// from then on: it counts at the odds of the first price seen `WAIT` later, if those are `least` hundredths or more.
    /// `KEPT_ODDS` of the odds it comes at is the most that `least` can be.
    pub fn tap(&mut self, column: u64, row: u64, stake: i128, least: u32) {
        let config = self.config.get();
        let now = *get_block_timepoint();
        let player = get_caller();
        ensure(stake >= config.least_stake, TaplineError::StakeTooSmall);
        let height = self
            .height(column)
            .filter(|_| on_sale(&config, column, now))
            .or_throw(TaplineError::ColumnClosed);
        let market = self.market(&config, now).or_throw(TaplineError::Paused);
        // For the most that is sold, if the box has become less likely than that since its player saw it.
        let left = starts(column).saturating_sub(now) / MS;
        let pays = Self::pays(&config, &market, column, row, height, now, Some(left))
            .filter(|pays| *pays as u64 >= odds::LEAST)
            .filter(|_| odds::is_near(&market, row * height, height))
            .or_throw(TaplineError::NotOnSale);
        ensure(least <= pays * KEPT_ODDS / 100, TaplineError::OddsMoved);
        let payout = Self::payout(stake, pays).or_throw(TaplineError::StakeTooLarge);
        let mut tap = self.tap_of(column, row, &player).unwrap_or(Tap {
            height,
            ..Tap::default()
        });
        ensure(tap.waits.len() < WAITS, TaplineError::TooMany);
        let is_above = market.price < row * height;
        tap.waits.push(Wait {
            stake,
            payout,
            least,
            came: now,
            is_above,
        });
        let waiting = |of: fn(&Wait) -> i128| tap.waits.iter().map(of).sum::<i128>();
        ensure(
            tap.payout + waiting(|wait| wait.payout) <= config.most_payout,
            TaplineError::BetTooLarge,
        );
        let room = self.rooms.at(&column).at(&is_above).get();
        let won = self.won(&player, is_above, column) + payout - stake;
        ensure(won <= room / SHARE, TaplineError::StakeTooLarge);
        let (place, has_wins) = (column % COLUMNS, self.has_wins(&player, is_above, column));
        self.claim(&player, is_above, column);
        if !has_wins {
            let mut wins = self.wins.at_mut(&player);
            let mut wins = wins.at_mut(&is_above);
            wins.at_mut(&place).delete_exclusive();
        }
        self.set_aside(&player, is_above, column, payout - stake);
        let staked = tap.stake + waiting(|wait| wait.stake);
        let mut taps = self.taps.at_mut(&column);
        let mut taps = taps.at_mut(&row);
        taps.at_mut(&player).set_exclusive(&tap);
        self.placed.lazy_increase(stake);
        self.undecided.at_mut(&column).lazy_increase(1);
        config
            .token
            .client()
            .transfer_from(&player, &get_current_address(), stake);
        // Its stake and not what it may win, which is still nobody's word.
        FlybyTokenClient::new(&config.token).hold_for(tag(column, row), &player, staked);
        log_event(&TapEvent {
            player,
            column,
            row,
            stake,
            height,
        });
    }

    /// Decides the taps on these boxes whose price came, see `tap`. Anyone may call this for anyone. When they do matters only to
    /// how much more a tap pays if its odds rose: that is as much as the column has room for by then, and nothing `RAISED` after
    /// it came or once its column has started. If no price came within `PATIENCE`, the stake goes back. Once the feed no longer knows, a tap counts at its stake: a hit brings no more than that.
    pub fn land(&mut self, taps: Vec<Place>) {
        let config = self.config.get();
        let now = *get_block_timepoint();
        let mut known = None;
        for place in &taps {
            self.decide_due(&config, place, now, &mut known);
        }
    }

    /// Pays a tap as soon as a price touched its box, or closes it once its
    /// column is over. Anyone may call this for anyone. What still waits long
    /// after it should have been decided is only decided by this.
    ///
    /// A touch is never taken back, so it can be paid at once. A second without
    /// a price holds none, and with too few prices the others get their stake back.
    pub fn settle(&mut self, column: u64, row: u64, player: &ContractAddress) {
        let config = self.config.get();
        let now = *get_block_timepoint();
        let place = Place {
            column,
            row,
            player: *player,
        };
        let tap = self
            .tap_of(column, row, player)
            .or_throw(TaplineError::NoTap);
        if let Some(wait) = tap.waits.first() {
            ensure(now >= wait.came + PATIENCE, TaplineError::TooEarly);
            return self.decide_due(&config, &place, now, &mut None);
        }
        let Tap {
            stake,
            payout,
            height,
            ..
        } = tap;
        let low = row * height;
        let from = column * COLUMN;
        let feed = config.feed.client();
        let (mut seen, mut hit) = (0, false);
        let seconds = if now / SECOND < from + KEPT {
            COLUMN
        } else {
            0
        };
        for bar in (from..from + seconds).filter_map(|second| feed.range(second, 1)) {
            seen += 1;
            hit |= bar.high >= low && bar.low < low + height;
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
        self.finish(&config, &place, &tap, paid);
    }

    pub fn totals(&self) -> Totals {
        let token = self.config.get().token;
        let (staked, back) = (self.staked.get(), self.back.get());
        Totals {
            taps: self.settled.get(),
            staked,
            paid: self.paid.get(),
            back,
            held: token.client().get_balance_of(&get_current_address()),
            owed: self.risk.get() + self.placed.get() - staked - back,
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
