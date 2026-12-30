//! A price feed other contracts on the session can read.
#![cfg_attr(not(feature = "dev"), no_std)]

use flyby_engine::*;
use thruput_sdk::storage::{Map, Value};
use thruput_sdk::*;

thruput_sdk::declare_mock_contract!();

const SECOND: u64 = 1_000_000_000;
/// Seconds of history kept: a week, longer than a session is meant to run.
const KEPT: u64 = 604_800;
/// So many prices are kept with their averages: 40 seconds and more, as one comes in each block at most.
const RECENT: u64 = 4096;
/// A longer silence than this starts the averages again.
const PATIENCE: u64 = 3;
/// The averages are kept in this part of a unit: in whole ones, an average over 256 seconds takes no notice of a change
/// smaller than 256, which is much for a token of a few cents.
const FINE: u64 = 1024;

#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Bar {
    pub second: u64,
    pub low: u64,
    pub high: u64,
    pub close: u64,
}

/// The quote's averages, times `FINE`.
#[contract_type]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Averages {
    pub fast: u64,
    pub slow: u64,
}

#[thruput_sdk::storage]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Feed {
    keeper: Value<ContractAddress>,
    quote: Value<Quote>,
    bars: Map<u64, Value<Bar>>,
    /// When the last price was seen.
    seen: Value<u64>,
    averages: Value<Averages>,
    /// How many prices came, and the last of them by their number.
    count: Value<u64>,
    recent: Map<u64, Value<Moment>>,
}

impl Feed {
    fn bar(&self, second: u64) -> Option<Bar> {
        let bar = self.bars.at(&(second % KEPT)).try_get().none_if_missing();
        bar.filter(|bar| bar.second == second)
    }

    /// Counts the second that just closed into the averages.
    fn close(&mut self, quote: &mut Quote, second: u64) {
        let Some(before) = second.checked_sub(5).and_then(|s| self.bar(s)) else {
            return;
        };
        let size = quote.price.abs_diff(before.close).saturating_mul(FINE);
        let seen = second.saturating_sub(quote.since).saturating_sub(4);
        if seen > 0 {
            let last = self.averages.get();
            let now = Averages {
                fast: average(last.fast, size, seen.min(32)),
                slow: average(last.slow, size, seen.min(256)),
            };
            self.averages.set_exclusive(&now);
            quote.fast = (now.fast + FINE / 2) / FINE;
            quote.slow = (now.slow + FINE / 2) / FINE;
        }
    }

    /// The first of the prices kept whose time by `of` is `at` or later. No price has an earlier one than those before it.
    fn first_by(&self, at: u64, of: impl Fn(&Moment) -> u64) -> Option<Moment> {
        let end = self.count();
        let oldest = end.saturating_sub(RECENT);
        let nth = |n: u64| self.recent.at(&(n % RECENT)).get();
        let (mut low, mut high, mut step) = (oldest, end, 1);
        // From the newest back, as those are asked for most.
        while high > oldest {
            let n = high.saturating_sub(step).max(oldest);
            if of(&nth(n)) < at {
                low = n + 1;
                break;
            }
            high = n;
            step *= 2;
        }
        while low < high {
            let middle = low + (high - low) / 2;
            if of(&nth(middle)) < at {
                low = middle + 1;
            } else {
                high = middle;
            }
        }
        // An earlier one may be gone.
        let is_known = low > oldest || oldest == 0;
        (is_known && low < end).then(|| nth(low))
    }

    fn count(&self) -> u64 {
        self.count.try_get().none_if_missing().unwrap_or(0)
    }

    fn post(&mut self, price: u64, seen: u64, until: u64, apart: bool) {
        ensure(get_caller() == self.keeper.get(), FeedError::NotKeeper);
        ensure(price > 0, FeedError::BadPrice);
        let at = get_block_timepoint();
        // A keeper's clock that ran ahead for a moment must not shut out what follows.
        let seen = seen.min(*at);
        let last = self.seen.try_get().none_if_missing().unwrap_or(0);
        ensure(*at <= until && seen >= last, FeedError::TooLate);
        self.seen.set_exclusive(&seen);
        let second = *at / SECOND;
        let fresh = Quote {
            price,
            at,
            since: second,
            fast: 0,
            slow: 0,
        };
        // The price in force when a second starts belongs to it too.
        let mut bar = Bar {
            second,
            low: price,
            high: price,
            close: price,
        };
        let mut quote = fresh;
        let last = self.quote.try_get().none_if_missing();
        match last.filter(|last| second - *last.at / SECOND <= PATIENCE) {
            None => self.averages.set_exclusive(&Averages::default()),
            Some(last) => {
                let before = *last.at / SECOND;
                quote = last;
                if second > before {
                    self.close(&mut quote, before);
                }
                if second - before <= 1 {
                    bar.low = price.min(last.price);
                    bar.high = price.max(last.price);
                }
                if let Some(now) = self.bar(second) {
                    bar.low = bar.low.min(now.low);
                    bar.high = bar.high.max(now.high);
                }
                quote.price = price;
                quote.at = at;
            }
        }
        self.bars.at_mut(&(second % KEPT)).set_exclusive(&bar);
        self.quote.set_exclusive(&quote);
        let count = self.count();
        let (low, high) = (bar.low, bar.high);
        let recent = Moment {
            quote,
            low,
            high,
            apart,
            seen,
        };
        self.recent.at_mut(&(count % RECENT)).set_exclusive(&recent);
        self.count.set_exclusive(&(count + 1));
        log_event(&PriceEvent { price, at });
    }
}

fn average(value: u64, next: u64, over: u64) -> u64 {
    if next >= value {
        value + (next - value) / over
    } else {
        value - (value - next) / over
    }
}

#[contract]
impl FlybyFeed for Feed {
    fn initialize(&mut self, keeper: &ContractAddress) {
        ensure(
            self.keeper.try_get().none_if_missing().is_none(),
            FeedError::AlreadyInitialized,
        );
        self.keeper.set_exclusive(keeper);
    }

    fn push(&mut self, price: u64, seen: u64, until: u64) {
        self.post(price, seen, until, false);
    }

    fn quote(&self) -> Option<Quote> {
        self.quote.try_get().none_if_missing()
    }

    fn range(&self, from: u64, seconds: u32) -> Option<Range> {
        let mut found: Option<Range> = None;
        let mut bars = 0;
        for second in from..from.saturating_add(seconds as u64) {
            let Some(bar) = self.bar(second) else {
                continue;
            };
            bars += 1;
            let range = found.get_or_insert(Range {
                low: bar.low,
                high: bar.high,
                complete: false,
            });
            range.low = range.low.min(bar.low);
            range.high = range.high.max(bar.high);
        }
        found.map(|range| Range {
            complete: bars == seconds,
            ..range
        })
    }
}

#[contract]
impl FlybyMoments for Feed {
    fn push_apart(&mut self, price: u64, seen: u64, until: u64) {
        self.post(price, seen, until, true);
    }

    fn first(&self, at: u64) -> Option<Moment> {
        self.first_by(at, |moment| *moment.quote.at)
    }

    fn seen_since(&self, at: u64) -> Option<Moment> {
        self.first_by(at, |moment| moment.seen)
    }
}
