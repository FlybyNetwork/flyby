//! A made-up price: a walk of random steps, ten a second, that anybody can work out again and nobody can choose.
//!
//! Each step takes a secret and a Stellar ledger. The secrets are a chain: each one's hash is the one before it, and the
//! keeper gives the end of the chain before the first step, so it can't change them later. The ledgers close after
//! that, so it could not know what the secrets would lead to. It knows the steps of a ledger once that ledger closed,
//! which is `AFTER_MS` and five seconds ahead or so.
//!
//! Which ledger a step takes follows from its time and from when Stellar's ledgers closed, never from when the keeper
//! brings one: where the next one could count already, the steps wait for it.
//! A ledger is known by the signature of one validator, who signs before all agree. So if two were proposed at once, which is
//! rare, the keeper could bring the one that Stellar didn't take. Anybody can see that later, as Stellar has another one.
//!
//! A step has its time from the start, so one that is shown late is the same step. Only when none came for `LATE` is
//! the time in between without a price, and the steps go on from where they were. The keeper can cause that by stopping,
//! and it picks the ledger with which they go on, as it does for the very first step. Nothing is sold then, and the
//! gaps are counted.
#![cfg_attr(not(feature = "dev"), no_std)]

extern crate alloc;

use alloc::vec::Vec;
use flyby_engine::*;
use thruput_sdk::crypto::{sha256, verify_signature_ed25519};
use thruput_sdk::storage::{Map, Value};
use thruput_sdk::*;

thruput_sdk::declare_mock_contract!();

const MS: u64 = 1_000_000;
/// The time from one step to the next.
pub const STEP_MS: u64 = 100;
/// Steps in a second.
pub const STEPS: u64 = 1000 / STEP_MS;
/// The price is a multiple of this: ten cents, in the units of the price feeds.
pub const UNIT: u64 = 10_000_000;
pub const START: u64 = 100_000 * UNIT;

/// One step in 256 / `LEAPS` is a leap, `LEAP` times as long as another would be.
pub const LEAPS: u8 = 4;
pub const LEAP: i64 = 10;

/// The secrets of a week: the price is then so far from zero still that no walk gets there.
pub const MOST_STEPS: u64 = 7 * 86_400 * STEPS;
/// A chain stops giving prices this many steps before its end, so that every square sold gets its steps.
pub const LAST: u64 = 60 * STEPS;
/// A step that is this many steps late is not shown for its own time any more.
pub const LATE: u64 = 60 * STEPS;
/// Seconds of history kept: a week.
const KEPT: u64 = 604_800;
/// Ledgers kept, more than close in that time.
const LEDGERS: u64 = KEPT / 4;

/// A ledger counts from this long after it closed, so that it is here by then.
pub const AFTER_MS: u64 = 2000;
/// And for this long whatever comes next. Stellar's nodes aim for five seconds between two, and one that is sooner waits.
/// From then on it counts only up to a next one that is here, so holding that back changes no step.
pub const LASTS_MS: u64 = 5000;
/// Two that closed this far apart may have had one between them, so none may follow the other.
pub const APART_MS: u64 = 9000;
/// The first ledger closes this long after the end of the chain was given, as Stellar's clock may be ahead of ours.
pub const BEFORE_MS: u64 = 1000;
/// `ENVELOPE_TYPE_SCPVALUE`, which Stellar's validators put before what they sign.
const SIGNED_AS: u32 = 4;

#[contract_exception]
pub enum ChaosError {
    NotKeeper = 1,
    AlreadyTold = 2,
    BadChain = 3,
    /// None of the validators signed it, or it closed at the wrong time.
    WrongLedger = 4,
    /// It does not lead to the secret before it.
    WrongSecret = 5,
    TooEarly = 6,
    /// The ledger that these steps need is not here.
    NoLedger = 7,
}

/// A ledger, and the first step it counted for.
#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Taken {
    pub ledger: Ledger,
    /// In tenths of a second since 1970, like every `slot`.
    pub from: u64,
}

/// Where the walk is.
#[contract_type]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Walk {
    /// The secret of the last step, or the end of the chain before the first one.
    pub secret: [u8; 32],
    /// How many steps this chain made.
    pub shown: u64,
    /// How many it has.
    pub steps: u64,
    pub price: u64,
    /// The time of the last step, of this chain or the one before it, or zero.
    pub slot: u64,
    /// The time of the first step since there was no price, or zero if this chain made none yet.
    pub since: u64,
    /// When the chain's end was given, in milliseconds.
    pub started: u64,
    /// How many ledgers were taken, and the last of them.
    pub taken: u64,
    /// The ledger that counts next.
    pub next: Option<Ledger>,
}

/// How often there was no price.
#[contract_type]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Gaps {
    pub count: u64,
    /// Of all of them together, in steps.
    pub steps: u64,
}

/// What is kept of a second.
#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Second {
    pub second: u64,
    /// The price as the second began counts too.
    pub low: u64,
    pub high: u64,
    pub close: u64,
    /// How many of its steps were shown. All of them make it complete.
    pub steps: u64,
    /// The number of the last of them in its chain, and which chain that was.
    pub shown: u64,
    pub started: u64,
    /// The ledger that the last of them took.
    pub taken: u64,
}

/// A new chain.
#[derive(Event, Clone, Debug)]
pub struct StartEvent {
    pub end: [u8; 32],
    pub steps: u64,
    /// The chain before it as it was left. All secrets that it showed follow from its last one.
    pub before: Option<Walk>,
}

/// The price goes on after a time without one.
#[derive(Event, Clone, Debug)]
pub struct GapEvent {
    pub from: u64,
    pub until: u64,
}

#[thruput_sdk::storage]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Chaos {
    keeper: Value<ContractAddress>,
    stellar: Value<Validators>,
    walk: Value<Walk>,
    gaps: Value<Gaps>,
    /// Chains that another one followed, by when they started.
    left: Map<u64, Value<Walk>>,
    seconds: Map<u64, Value<Second>>,
    ledgers: Map<u64, Value<Taken>>,
}

/// What a validator signs of a ledger.
pub fn signed(network: &[u8; 32], ledger: &Ledger) -> [u8; 84] {
    let mut bytes = [0; 84];
    bytes[..32].copy_from_slice(network);
    bytes[32..36].copy_from_slice(&SIGNED_AS.to_be_bytes());
    bytes[36..68].copy_from_slice(&ledger.transactions);
    bytes[68..76].copy_from_slice(&ledger.closed.to_be_bytes());
    bytes[76..].copy_from_slice(&ledger.closed_ms.to_be_bytes());
    bytes
}

/// The random bits of a step.
pub fn bits(secret: &[u8; 32], ledger: &Ledger) -> [u8; 32] {
    let mut bytes = [0; 88];
    bytes[..16].copy_from_slice(b"flyby_chaos/step");
    bytes[16..48].copy_from_slice(secret);
    bytes[48..80].copy_from_slice(&ledger.transactions);
    bytes[80..].copy_from_slice(&ledger.closed_ms.to_be_bytes());
    *sha256(&bytes)
}

/// How far a step goes, in `UNIT`s: as many as 64 coins have heads more than 32, and ten times that for a leap.
pub fn step(bits: &[u8; 32]) -> i64 {
    let coins = bits[..8].iter().map(|byte| byte.count_ones() as i64);
    let size = coins.sum::<i64>() - 32;
    if bits[8] < LEAPS { size * LEAP } else { size }
}

/// The price after a step.
pub fn after(price: u64, bits: &[u8; 32]) -> u64 {
    price
        .saturating_add_signed(step(bits) * UNIT as i64)
        .max(UNIT)
}

fn now_ms() -> u64 {
    *get_block_timepoint() / MS
}

/// The first step that a ledger counts for.
fn counts_from(ledger: &Ledger) -> u64 {
    (ledger.closed_ms + AFTER_MS).div_ceil(STEP_MS)
}

/// The first step that the ledger after this one may count for.
fn counts_until(ledger: &Ledger) -> u64 {
    counts_from(ledger) + LASTS_MS / STEP_MS
}

impl Walk {
    /// Whether the next step begins a new run: what was sold on this one is over by then, as a square is sold less than
    /// `LATE` before its column ends.
    fn is_silent(&self, now: u64) -> bool {
        self.since == 0 || self.slot + LATE < now
    }
}

impl Chaos {
    fn only_keeper(&self) {
        ensure(get_caller() == self.keeper.get(), ChaosError::NotKeeper);
    }

    fn walking(&self) -> Option<Walk> {
        self.walk.try_get().none_if_missing()
    }

    fn kept(&self, second: u64) -> Option<Second> {
        let kept = self.seconds.at(&(second % KEPT)).try_get();
        kept.none_if_missing().filter(|kept| kept.second == second)
    }

    fn count_gap(&mut self, from: u64, until: u64) {
        let gaps = self.gaps.get();
        self.gaps.set_exclusive(&Gaps {
            count: gaps.count + 1,
            steps: gaps.steps + until - from,
        });
        log_event(&GapEvent { from, until });
    }

    fn take(&mut self, walk: &mut Walk, ledger: Ledger, from: u64) -> Taken {
        let taken = Taken { ledger, from };
        walk.taken += 1;
        let mut place = self.ledgers.at_mut(&(walk.taken % LEDGERS));
        place.set_exclusive(&taken);
        taken
    }
}

#[contract(throws = ChaosError, emits(StartEvent, GapEvent, PriceEvent))]
impl Chaos {
    /// Whose signature counts for a ledger. For good.
    pub fn trust(&mut self, stellar: &Validators) {
        self.only_keeper();
        let has = self.stellar.try_get().none_if_missing().is_some();
        ensure(!has, ChaosError::AlreadyTold);
        self.stellar.set_exclusive(stellar);
        self.gaps.set_exclusive(&Gaps::default());
    }

    pub fn validators(&self) -> Validators {
        self.stellar.get()
    }

    /// Gives the end of a new chain of so many secrets: what the first of them hashes to. The price starts anew. A chain
    /// that is not used up can be left only after a silence.
    pub fn start(&mut self, end: [u8; 32], steps: u64) {
        self.only_keeper();
        ensure(steps > LAST && steps <= MOST_STEPS, ChaosError::BadChain);
        let old = self.walking();
        let is_over = old
            .as_ref()
            .is_none_or(|old| old.shown == old.steps || old.is_silent(now_ms() / STEP_MS));
        ensure(is_over, ChaosError::TooEarly);
        let (slot, taken) = old.as_ref().map_or((0, 0), |old| (old.slot, old.taken));
        if let Some(old) = old.as_ref().filter(|old| old.shown > 0) {
            self.left.at_mut(&old.started).set_exclusive(old);
        }
        self.walk.set_exclusive(&Walk {
            secret: end,
            shown: 0,
            steps,
            price: START,
            slot,
            since: 0,
            started: now_ms(),
            taken,
            next: None,
        });
        log_event(&StartEvent {
            end,
            steps,
            before: old,
        });
    }

    /// Brings the ledger that counts next. It has to be the one after the last, as far as its time tells.
    pub fn bring(&mut self, ledger: &Ledger) {
        self.only_keeper();
        let mut walk = self.walk.get();
        let follows = if walk.is_silent(now_ms() / STEP_MS) {
            // All that was sold is over, so it makes no difference which one it is.
            ledger.closed_ms > walk.started + BEFORE_MS
        } else {
            let last = self.ledgers.at(&(walk.taken % LEDGERS)).get().ledger;
            let apart = ledger.closed_ms.saturating_sub(last.closed_ms);
            walk.next.is_none() && apart > 0 && apart < APART_MS
        };
        let Validators { network, keys } = self.stellar.get();
        let is_signed = follows
            && keys.contains(&ledger.validator)
            && verify_signature_ed25519(
                &ledger.validator.into(),
                &ledger.signature.into(),
                &signed(&network, ledger),
            );
        ensure(is_signed, ChaosError::WrongLedger);
        walk.next = Some(*ledger);
        self.walk.set_exclusive(&walk);
    }

    /// Shows the secret of step `shown` of the chain that began at `started`. All before it follow from it, so it makes
    /// every step up to that one. Does nothing if they are made, as calls may land in any order.
    pub fn show(&mut self, started: u64, shown: u64, secret: [u8; 32]) {
        self.only_keeper();
        let mut walk = self.walk.get();
        if walk.started != started || shown <= walk.shown {
            return;
        }
        let count = shown - walk.shown;
        let now = now_ms() / STEP_MS;
        ensure(shown <= walk.steps && count <= LATE, ChaosError::BadChain);
        let mut secrets = Vec::with_capacity(count as usize);
        secrets.push(secret);
        for i in 1..count as usize {
            secrets.push(*sha256(&secrets[i - 1]));
        }
        let first = secrets[count as usize - 1];
        ensure(*sha256(&first) == walk.secret, ChaosError::WrongSecret);

        let mut taken = None;
        if walk.is_silent(now) {
            // At a whole second, or one could have steps from before and after.
            let from = (now + 1 - count) / STEPS * STEPS;
            let next = walk.next.take().or_throw(ChaosError::NoLedger);
            ensure(
                from >= counts_from(&next) && from / STEPS > walk.slot / STEPS,
                ChaosError::TooEarly,
            );
            // Also between two chains.
            if walk.slot > 0 && from > walk.slot + 1 {
                self.count_gap(walk.slot + 1, from);
            }
            walk.since = from;
            walk.slot = from - 1;
            taken = Some(self.take(&mut walk, next, from));
        }
        let mut taken = taken.unwrap_or_else(|| self.ledgers.at(&(walk.taken % LEDGERS)).get());
        ensure(walk.slot + count <= now, ChaosError::TooEarly);

        let mut open: Option<Second> = None;
        for secret in secrets.iter().rev() {
            walk.slot += 1;
            walk.shown += 1;
            let until = counts_until(&taken.ledger);
            let is_due = |next: &Ledger| walk.slot >= until.max(counts_from(next));
            if let Some(next) = walk.next.filter(is_due) {
                let from = walk.slot;
                walk.next = None;
                taken = self.take(&mut walk, next, from);
            }
            ensure(
                walk.next.is_some() || walk.slot < counts_until(&taken.ledger),
                ChaosError::NoLedger,
            );
            let before = walk.price;
            walk.price = after(before, &bits(secret, &taken.ledger));
            let second = walk.slot / STEPS;
            if let Some(done) = open.filter(|open| open.second != second) {
                self.seconds
                    .at_mut(&(done.second % KEPT))
                    .set_exclusive(&done);
                open = None;
            }
            let has = open.or_else(|| self.kept(second)).unwrap_or(Second {
                second,
                low: before,
                high: before,
                close: before,
                steps: 0,
                shown: 0,
                started,
                taken: 0,
            });
            open = Some(Second {
                low: has.low.min(walk.price),
                high: has.high.max(walk.price),
                close: walk.price,
                steps: has.steps + 1,
                shown: walk.shown,
                taken: walk.taken,
                ..has
            });
        }
        if let Some(open) = open {
            self.seconds
                .at_mut(&(open.second % KEPT))
                .set_exclusive(&open);
        }
        walk.secret = secret;
        self.walk.set_exclusive(&walk);
        log_event(&PriceEvent {
            price: walk.price,
            at: TimePoint::new(walk.slot * STEP_MS * MS),
        });
    }

    pub fn walk(&self) -> Option<Walk> {
        self.walking()
    }

    /// An earlier chain as it was left, if it made any steps. All secrets that it showed follow from its last one.
    pub fn left(&self, started: u64) -> Option<Walk> {
        self.left.at(&started).try_get().none_if_missing()
    }

    /// The gaps that ended, and how many steps long they were together.
    pub fn gaps(&self) -> Gaps {
        self.gaps.get()
    }

    pub fn second(&self, second: u64) -> Option<Second> {
        self.kept(second)
    }

    /// The `n`th ledger that was taken.
    pub fn ledger(&self, n: u64) -> Option<Taken> {
        let taken = self.walking()?.taken;
        ensure(n > 0 && n <= taken, ChaosError::WrongLedger);
        (n + LEDGERS > taken).then(|| self.ledgers.at(&(n % LEDGERS)).get())
    }
}

#[contract]
impl FlybyFeed for Chaos {
    fn initialize(&mut self, keeper: &ContractAddress) {
        ensure(
            self.keeper.try_get().none_if_missing().is_none(),
            FeedError::AlreadyInitialized,
        );
        self.keeper.set_exclusive(keeper);
    }

    /// Nobody posts this price.
    fn push(&mut self, _price: u64, _seen: u64, _until: u64) {
        throw(FeedError::NotKeeper)
    }

    /// `at` is the time of the last step. None before the first one, and when the chain is about to end. There are no
    /// averages, as the size of a step has nothing to do with those before it.
    fn quote(&self) -> Option<Quote> {
        let walk = self.walking()?;
        (walk.since > 0 && walk.shown + LAST <= walk.steps).then(|| Quote {
            price: walk.price,
            at: TimePoint::new(walk.slot * STEP_MS * MS),
            since: walk.since / STEPS,
            fast: 0,
            slow: 0,
        })
    }

    /// A second counts as complete once all of its steps were shown.
    fn range(&self, from: u64, seconds: u32) -> Option<Range> {
        let seconds = from..from.saturating_add(seconds as u64);
        let count = seconds.clone().count();
        let kept: Vec<Second> = seconds.filter_map(|second| self.kept(second)).collect();
        Some(Range {
            low: kept.iter().map(|kept| kept.low).min()?,
            high: kept.iter().map(|kept| kept.high).max()?,
            complete: kept.len() == count && kept.iter().all(|kept| kept.steps == STEPS),
        })
    }
}
