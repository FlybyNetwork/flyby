//! Coin flip: double or nothing, against somebody who waits with the same stake on the other side, or else against the
//! bank. Its Stellar half is `apps/coinflip/stellar`.
//!
//! Everyone on a coin sends the hash of a secret with their stake. The operator answers, then the secrets are opened at the
//! random contract, and the last one lands the coin.
//!
//! The tokens held are always the bank, one stake for each player who waits, and two for each coin in the air. A coin that the
//! operator never answers gives both stakes back. The bank does not lose then: a player can send more flips than get an
//! answer, and would win those. Nor does the operator win by it, as it can't know yet who would.
#![cfg_attr(not(feature = "dev"), no_std)]

extern crate alloc;

use alloc::vec::Vec;
use flyby_engine::*;
use thruput_erc20_if::ERC20Client;
use thruput_sdk::crypto::sha256;
use thruput_sdk::storage::{Balance, Deletable, Map, RCQ, Value};
use thruput_sdk::*;

thruput_sdk::declare_mock_contract!();

const MS: u64 = 1_000_000;
const SECOND: u64 = 1000 * MS;
/// The smallest stake, in the token's smallest unit: one XLM.
pub const LEAST: i128 = 10_000_000;
/// The bank puts no more than this part of itself on one flip.
pub const SHARE: i128 = 10;
/// If the operator has not answered after this long, every stake on the coin can go back.
pub const LOST_MS: u64 = 60_000;
/// Whoever has not opened their secret this long after somebody asked for the end of an answered coin loses their stake.
pub const OPEN_MS: u64 = 3_600_000;
/// One timer sees to all such coins, as an app can have 1,000 at most and a stranger could take them all. This is its tag.
pub const TIMER: u64 = 0;
pub const BEAT_MS: u32 = 1000;
/// The session was away if nothing noted for longer than this that it is there. `OPEN_MS` begins again then. Calls that come every 30
/// seconds or more often always keep it going, as one that comes sooner than `DROPPED` after the timer's time isn't noted.
pub const AWAY_MS: u64 = 30_000 + BEAT_MS as u64 + DROPPED / MS;
/// But whoever has had this much time in all gets no more. Of each time that the session was away, `AWAY_MS` counts.
pub const MOST_MS: u64 = 3 * OPEN_MS;
/// The most coins that it ends in a call, which has to fit into a transaction. The others wait for the next one.
pub const EACH_TICK: usize = 16;
/// And the most that it does in all, by what it costs: a look is 1, as a coin that landed keeps its place until its hour is over,
/// more time for one is 2, and an end 5. The calls of a block can also put no more than 250 in one queue.
pub const WORK: usize = 250;
/// And the most seconds that it catches up on, after a time in which nothing ran.
const CATCH_UP: u64 = 1000;
/// So late, a call has lost many blocks to others that change the same as it. A quiet session makes one block in a second or two. It
/// then ends the first coin alone, and as many calls after it one each.
const LATE: u64 = 5 * SECOND;
/// Then it does this part of `WORK`, as it may also have run out of gas.
const LESS: usize = 4;
/// So late, that didn't help either, so it sets the first coin aside for `LATER`, which changes nothing that others need.
const HELD_UP: u64 = 10 * SECOND;
const LATER: u64 = 60 * SECOND;
/// Later than this, it was dropped, or doesn't run.
const DROPPED: u64 = 10 * SECOND;
/// Stellar gets the count this often at most, while coins are flipped.
pub const SAVE_MS: u64 = 60_000;
const SIZE: usize = 64;

#[contract_exception]
pub enum CoinflipError {
    AlreadyInitialized = 1,
    NotAllowed = 2,
    /// The coin came from a contract other than this one's on Stellar.
    Stranger = 3,
    /// The coin is not on the session, or is here already.
    NotHere = 4,
    BadStake = 5,
    /// This player's last coin has not landed yet.
    InTheAir = 6,
    /// Somebody waits with this stake on this side already.
    SeatTaken = 7,
    /// It is more than the bank puts on one flip.
    BankTooSmall = 8,
    NobodyWaits = 9,
    /// There is no such coin in the air, or there is still time to answer or to open.
    NotLost = 10,
}

#[contract_type]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Config {
    pub port: Address<FlybyPortClient>,
    /// The coin's contract on Stellar.
    pub home: StellarAddress,
    pub tasks: Address<FlybyTasksClient>,
    pub random: Address<FlybyRandomClient>,
    pub token: Address<ERC20Client>,
}

/// Somebody with a stake on a side, and the hash of their browser's secret.
#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Player {
    pub address: ContractAddress,
    pub hash: [u8; 32],
}

/// Somebody who waits for the other side.
#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Seat {
    pub player: ContractAddress,
    pub stake: i128,
    pub heads: bool,
}

/// A coin in the air.
#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Flip {
    pub player: Player,
    /// Who has the other side, and nobody if it is the bank.
    pub rival: Option<Player>,
    pub stake: i128,
    /// The player's side.
    pub heads: bool,
    pub at: TimePoint,
    /// What the random contract knows it by.
    pub tag: u64,
}

/// How far the timer is.
#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Timer {
    /// The last second that it is done with.
    pub done: u64,
    /// When it last ran.
    pub ran: TimePoint,
    /// So many of its next calls end one coin each.
    pub alone: u32,
    /// The last sign that the session is there: when the timer ran, or somebody's call while it didn't.
    pub seen: TimePoint,
    /// Since when the session is there. No hour began before that.
    pub since: TimePoint,
    /// How long it was there in all, in nanoseconds, with `AWAY_MS` of each time that it was away.
    pub there: u64,
}

/// Somebody asked for the end of a coin.
#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Wait {
    /// When the coin was tossed. A wait that began in the block in which its coin ended stays, and is none for the player's next one.
    pub flip: TimePoint,
    pub at: TimePoint,
    /// As the timer had it then.
    pub there: u64,
}

impl Timer {
    /// Every call that ends coins comes here first, itself or by `keep_timer`. So a coin only ends after an hour without a gap of more than
    /// `AWAY_MS` between two signs of life, or after `MOST_MS` in pieces, as the winner's money would else stay as long as somebody likes.
    fn sees(&mut self, now: TimePoint) {
        let gap = *now - *self.seen;
        if gap > AWAY_MS * MS {
            self.since = now;
        }
        self.there += gap.min(AWAY_MS * MS);
        self.seen = now;
    }
}

/// Everything a page shows.
#[contract_type]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Look {
    pub is_open: bool,
    /// The most that the bank puts on one flip.
    pub most: i128,
    pub seats: Vec<Seat>,
    /// This player's coin in the air, whether they tossed it or waited for whoever did.
    pub flip: Option<Flip>,
}

/// Somebody began to wait, or no longer does without a flip.
#[derive(Event, Clone, Debug)]
pub struct SeatEvent {
    #[topic]
    pub player: ContractAddress,
    pub stake: i128,
    pub heads: bool,
    pub is_taken: bool,
}

#[derive(Event, Clone, Debug)]
pub struct TossEvent {
    #[topic]
    pub player: ContractAddress,
    pub flip: Flip,
}

#[derive(Event, Clone, Debug)]
pub struct LandEvent {
    #[topic]
    pub player: ContractAddress,
    pub flip: Flip,
    /// Whether it shows heads. Nothing if it never landed.
    pub heads: Option<bool>,
    /// Whether the player got both stakes. Nothing if each side got its own back.
    pub won: Option<bool>,
}

/// A coin that landed is in the count, with all that `link` takes.
#[derive(Event, Clone, Debug)]
pub struct CountEvent {
    pub flip: Flip,
    /// 1 for the first coin of all.
    pub number: u64,
    /// The random value.
    pub value: [u8; 32],
    /// The hash of all coins before this one.
    pub before: [u8; 32],
}

#[thruput_sdk::storage]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Coinflip {
    config: Value<Config>,
    /// The delegation of the coin.
    coin: Value<u64>,
    /// False once the coin has gone home.
    here: Value<bool>,
    /// What is on no flip.
    bank: Balance,
    /// By stake and side.
    seats: Map<(i128, bool), Value<Player>>,
    /// By `tag`.
    flips: Map<u64, Value<Flip>>,
    /// By `tag`, once somebody asked for the end of the coin in the air.
    waits: Map<u64, Value<Wait>>,
    /// The coins that the timer looks at in each second, by `tag` and when they were tossed, as a player's next one has the same tag.
    /// In one block 250 can be put in the same one, by all calls together. The timer puts in half as many at most. If it's lost to others who
    /// fill that second, it runs again, and once the next second begins their coins go into a later one.
    due: Map<u64, RCQ<(u64, TimePoint)>>,
    timer: Value<Timer>,
    /// Who tossed the coin in the air that somebody who waited is on, by the one who waited.
    met: Map<ContractAddress, Value<ContractAddress>>,
    count: Value<Count>,
}

/// What Stellar keeps of all coins that landed.
#[contract_type]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Count {
    pub flips: u64,
    pub heads: u64,
    /// All that was put on them, by both sides.
    pub staked: i128,
    /// Of every coin so far, each with the hash before it. See `link`.
    pub hash: [u8; 32],
    /// When Stellar was last sent it, in milliseconds.
    pub saved: u64,
    /// How many flips it had then.
    pub sent: u64,
}

impl Count {
    /// Whether Stellar can be told again.
    fn is_due(&self) -> bool {
        *get_block_timepoint() / MS >= self.saved + SAVE_MS
    }

    /// A coin that was never flipped is empty.
    fn decode(state: &State) -> Option<Self> {
        if state.is_empty() {
            return Some(Count::default());
        }
        let bytes = <&[u8; SIZE]>::try_from(state.as_slice()).ok()?;
        let flips = u64::from_be_bytes(bytes[..8].try_into().ok()?);
        Some(Count {
            flips,
            heads: u64::from_be_bytes(bytes[8..16].try_into().ok()?),
            staked: i128::from_be_bytes(bytes[16..32].try_into().ok()?),
            hash: bytes[32..].try_into().ok()?,
            saved: 0,
            sent: flips,
        })
    }

    fn encode(&self) -> State {
        let mut bytes = [0; SIZE];
        bytes[..8].copy_from_slice(&self.flips.to_be_bytes());
        bytes[8..16].copy_from_slice(&self.heads.to_be_bytes());
        bytes[16..32].copy_from_slice(&self.staked.to_be_bytes());
        bytes[32..].copy_from_slice(&self.hash);
        let state = bytes.as_slice().try_into().ok();
        state.or_throw(CoinflipError::NotHere)
    }
}

/// Which side a random value lands the coin on. Half of all values begin with a bit that is not set.
pub fn is_heads(value: &[u8; 32]) -> bool {
    value[0] < 128
}

/// What the random contract knows a player's coins by. Two whose addresses begin alike would wait for each other.
pub fn tag(player: &ContractAddress) -> u64 {
    u64::from_be_bytes(core::array::from_fn(|i| player.as_slice()[i]))
}

/// What a flip is about, for the operator's proof. The bank as a rival is 32 zeros.
pub fn terms(flip: &Flip) -> [u8; 32] {
    let rival = flip.rival.map_or([0; 32], |rival| *rival.address);
    let mut bytes = [0; 81];
    bytes[..32].copy_from_slice(flip.player.address.as_slice());
    bytes[32..64].copy_from_slice(&rival);
    bytes[64..80].copy_from_slice(&flip.stake.to_be_bytes());
    bytes[80] = u8::from(flip.heads);
    *sha256(&bytes)
}

/// The hash of all coins up to this one, by the hash of those before it. The bank as a rival is 64 zeros.
pub fn link(before: &[u8; 32], flip: &Flip, value: &[u8; 32]) -> [u8; 32] {
    let Player { address, hash } = &flip.player;
    let (rival, theirs) = flip
        .rival
        .map_or(([0; 32], [0; 32]), |rival| (*rival.address, rival.hash));
    let parts: [&[u8]; 9] = [
        before,
        &flip.tag.to_be_bytes(),
        address.as_slice(),
        hash,
        &rival,
        &theirs,
        &flip.stake.to_be_bytes(),
        &[u8::from(flip.heads)],
        value,
    ];
    let (mut bytes, mut end) = ([0; 217], 0);
    for part in parts {
        bytes[end..end + part.len()].copy_from_slice(part);
        end += part.len();
    }
    *sha256(&bytes)
}

/// What a stake that waits is known by to the token. One on a coin in the air goes by the coin's `tag`, which is far larger.
fn seat_id(stake: i128, heads: bool) -> u64 {
    let id = u64::try_from(stake * 2 + i128::from(heads)).ok();
    id.or_throw(CoinflipError::BadStake)
}

impl Coinflip {
    fn here(&self) -> Option<u64> {
        let here = self.here.try_get().none_if_missing().unwrap_or(false);
        here.then(|| self.coin.get())
    }

    fn seat(&self, stake: i128, heads: bool) -> Option<Player> {
        self.seats.at(&(stake, heads)).try_get().none_if_missing()
    }

    fn in_the_air(&self, player: &ContractAddress) -> Option<Flip> {
        self.flips.at(&tag(player)).try_get().none_if_missing()
    }

    /// The coin that this player waited for, once somebody came.
    fn met_by(&self, rival: &ContractAddress) -> Option<Flip> {
        let player = self.met.at(rival).try_get().none_if_missing()?;
        self.in_the_air(&player)
    }

    fn pay(&self, player: &ContractAddress, amount: i128) {
        self.config.get().token.client().transfer(player, amount);
    }

    /// Says that a player has this much here. Until a coin lands that is their stake, and who wins it is nobody's word.
    fn hold(&self, id: u64, player: &ContractAddress, amount: i128) {
        FlybyTokenClient::new(&self.config.get().token).hold_for(id, player, amount);
    }

    /// Takes a player out of their seat.
    fn stand_up(&mut self, stake: i128, heads: bool, player: &ContractAddress) {
        self.seats.at_mut(&(stake, heads)).delete_exclusive();
        self.hold(seat_id(stake, heads), player, 0);
    }

    fn toss(&mut self, flip: Flip) {
        let Player { address, hash } = flip.player;
        let mut hashes = alloc::vec![hash];
        hashes.extend(flip.rival.map(|rival| rival.hash));
        self.flips.at_mut(&flip.tag).set_exclusive(&flip);
        self.hold(flip.tag, &address, flip.stake);
        if let Some(rival) = flip.rival {
            self.hold(flip.tag, &rival.address, flip.stake);
            self.met.at_mut(&rival.address).set_exclusive(&address);
        }
        log_event(&TossEvent {
            player: address,
            flip,
        });
        let random = self.config.get().random.client();
        random.request_sealed(flip.tag, terms(&flip), &hashes);
    }

    /// Ends a flip. `won` is whether the player gets both stakes, and nothing if each side gets its own.
    fn end(&mut self, flip: Flip, heads: Option<bool>, won: Option<bool>) {
        let Flip {
            player,
            rival,
            stake,
            tag,
            ..
        } = flip;
        self.flips.at_mut(&tag).delete_exclusive();
        if self.waits.at(&tag).try_get().none_if_missing().is_some() {
            self.waits.at_mut(&tag).delete_exclusive();
        }
        self.hold(tag, &player.address, 0);
        if let Some(Player { address, .. }) = rival {
            self.hold(tag, &address, 0);
            // Somebody else may have come for another stake of theirs since.
            let last = self.met.at(&address).try_get().none_if_missing();
            if last == Some(player.address) {
                self.met.at_mut(&address).delete_exclusive();
            }
        }
        let (to_player, to_rival) = match won {
            Some(true) => (2 * stake, 0),
            Some(false) => (0, 2 * stake),
            None => (stake, stake),
        };
        if to_player > 0 {
            self.pay(&player.address, to_player);
        }
        match rival {
            Some(rival) if to_rival > 0 => self.pay(&rival.address, to_rival),
            None => self.bank.increase(to_rival),
            _ => {}
        }
        log_event(&LandEvent {
            player: player.address,
            flip,
            heads,
            won,
        });
    }

    /// When the time to open the secrets of this coin is over, once somebody asked for its end. It never comes nearer, and also runs on
    /// if the timer doesn't.
    fn ends_at(&self, flip: &Flip, timer: &Timer) -> Option<TimePoint> {
        let wait = self.waits.at(&flip.tag).try_get().none_if_missing()?;
        if wait.flip != flip.at {
            return None;
        }
        let ends = *wait.at.max(timer.since) + OPEN_MS * MS;
        let last =
            *wait.at.max(timer.seen) + (MOST_MS * MS).saturating_sub(timer.there - wait.there);
        Some(TimePoint::new(ends.min(last)))
    }

    /// Has the timer look at a coin at `at`, or up to two seconds later.
    fn look_at(&mut self, flip: &Flip, at: TimePoint) {
        let next = *get_block_timepoint() / SECOND + 1;
        let second = at.div_ceil(SECOND).max(next);
        self.due.at_mut(&second).insert(&(flip.tag, flip.at));
    }

    /// Starts the timer, or starts it again if it was dropped or doesn't run, and says whether it did. Every call from outside comes here,
    /// so after a silence the first one notes that the session is back.
    fn keep_timer(&mut self) -> bool {
        let now = get_block_timepoint();
        let tasks = self.config.get().tasks.client();
        let task = tasks.task(&get_current_address(), TIMER);
        if task.is_some_and(|task| *now <= *task.due + DROPPED) {
            return false;
        }
        tasks.schedule(TIMER, BEAT_MS, u32::MAX);
        let timer = self.timer.try_get().none_if_missing();
        let mut timer = timer.unwrap_or(Timer {
            done: *now / SECOND,
            ran: now,
            alone: 0,
            seen: now,
            since: now,
            there: 0,
        });
        timer.sees(now);
        self.timer.set_exclusive(&timer);
        true
    }

    /// Ends a coin that the operator has answered, by what is open.
    fn settle(&mut self, flip: Flip) {
        let sealed = self.config.get().random.client().take_back(flip.tag);
        if let Some(value) = sealed.number() {
            return self.land(flip, value);
        }
        let opened = |place: usize| sealed.secrets.get(place).copied().flatten().is_some();
        let won = match (opened(0), flip.rival.is_none() || opened(1)) {
            (false, false) => None,
            (player, _) => Some(player),
        };
        self.end(flip, None, won);
    }

    fn land(&mut self, flip: Flip, value: [u8; 32]) {
        let heads = is_heads(&value);
        self.end(flip, Some(heads), Some(heads == flip.heads));
        let Some(delegation) = self.here() else {
            return;
        };
        let mut count = self.count.get();
        count.flips += 1;
        log_event(&CountEvent {
            flip,
            number: count.flips,
            value,
            before: count.hash,
        });
        count.hash = link(&count.hash, &flip, &value);
        count.heads += u64::from(heads);
        count.staked = count.staked.saturating_add(2 * flip.stake);
        self.keep(delegation, count);
    }

    /// Keeps the count, and sends it to Stellar if that is not too soon after the last time.
    fn keep(&mut self, delegation: u64, mut count: Count) {
        if count.is_due() {
            (count.saved, count.sent) = (*get_block_timepoint() / MS, count.flips);
            let port = self.config.get().port;
            port.client().commit(delegation, count.encode());
        }
        self.count.set_exclusive(&count);
    }
}

#[contract(throws = CoinflipError, emits(SeatEvent, TossEvent, LandEvent, CountEvent))]
impl Coinflip {
    pub fn initialize(&mut self, config: &Config) {
        ensure(
            self.config.try_get().none_if_missing().is_none(),
            CoinflipError::AlreadyInitialized,
        );
        self.config.set_exclusive(config);
    }

    /// The coins that landed so far, once the coin was here.
    pub fn count(&self) -> Option<Count> {
        self.count.try_get().none_if_missing()
    }

    pub fn bank(&self) -> i128 {
        self.bank.get()
    }

    /// What there is for `player`, and who waits with one of these stakes.
    pub fn look(&self, player: &ContractAddress, stakes: Vec<i128>) -> Look {
        let sides = stakes
            .iter()
            .flat_map(|stake| [(*stake, true), (*stake, false)]);
        Look {
            is_open: self.here().is_some(),
            most: self.bank.get() / SHARE,
            seats: sides
                .filter_map(|(stake, heads)| {
                    let player = self.seat(stake, heads)?.address;
                    Some(Seat {
                        player,
                        stake,
                        heads,
                    })
                })
                .collect(),
            flip: self.in_the_air(player).or_else(|| self.met_by(player)),
        }
    }

    /// Adds to the bank. Nobody can take it out again.
    pub fn fund(&mut self, amount: i128) {
        self.keep_timer();
        ensure(amount > 0, CoinflipError::BadStake);
        self.bank.increase(amount);
        let token = self.config.get().token;
        token
            .client()
            .transfer_from(&get_caller(), &get_current_address(), amount);
    }

    /// Puts a stake on a side. If nobody waits with the same on the other one, the bank takes it at once, or with
    /// `waits` the caller waits for somebody who does.
    pub fn flip(&mut self, heads: bool, stake: i128, hash: [u8; 32], waits: bool) {
        self.keep_timer();
        ensure(self.here().is_some(), CoinflipError::NotHere);
        ensure(stake >= LEAST, CoinflipError::BadStake);
        let address = get_caller();
        ensure(self.in_the_air(&address).is_none(), CoinflipError::InTheAir);
        let player = Player { address, hash };
        let rival = self
            .seat(stake, !heads)
            .filter(|rival| rival.address != address);
        if rival.is_none() && waits {
            ensure(self.seat(stake, heads).is_none(), CoinflipError::SeatTaken);
            self.seats.at_mut(&(stake, heads)).set_exclusive(&player);
            self.hold(seat_id(stake, heads), &address, stake);
            log_event(&SeatEvent {
                player: address,
                stake,
                heads,
                is_taken: true,
            });
        } else {
            if let Some(rival) = &rival {
                self.stand_up(stake, !heads, &rival.address);
            } else {
                ensure(
                    stake <= self.bank.get() / SHARE,
                    CoinflipError::BankTooSmall,
                );
                self.bank.decrease(stake);
            }
            self.toss(Flip {
                player,
                rival,
                stake,
                heads,
                at: get_block_timepoint(),
                tag: tag(&address),
            });
        }
        let token = self.config.get().token;
        token
            .client()
            .transfer_from(&address, &get_current_address(), stake);
    }

    /// Gives a stake that waits back to whoever put it there, who alone may ask. Once the coin has gone home anyone may, as nobody
    /// can come for it any more.
    pub fn leave(&mut self, heads: bool, stake: i128) {
        self.keep_timer();
        let seat = self.seat(stake, heads);
        let player = seat.or_throw(CoinflipError::NobodyWaits).address;
        ensure(
            player == get_caller() || self.here().is_none(),
            CoinflipError::NobodyWaits,
        );
        self.stand_up(stake, heads, &player);
        log_event(&SeatEvent {
            player,
            stake,
            heads,
            is_taken: false,
        });
        self.pay(&player, stake);
    }

    /// Tosses a coin for two who wait with this stake on opposite sides, as they do if both came in the same block.
    /// Anyone may ask for it.
    pub fn meet(&mut self, stake: i128) {
        self.keep_timer();
        ensure(self.here().is_some(), CoinflipError::NotHere);
        let [heads, tails] = [true, false].map(|heads| {
            let seat = self.seat(stake, heads);
            seat.or_throw(CoinflipError::NobodyWaits)
        });
        ensure(heads.address != tails.address, CoinflipError::NobodyWaits);
        // Whoever tosses it can have no other coin in the air.
        let is_free = self.in_the_air(&heads.address).is_none();
        let (player, rival) = if is_free {
            (heads, tails)
        } else {
            (tails, heads)
        };
        ensure(
            self.in_the_air(&player.address).is_none(),
            CoinflipError::InTheAir,
        );
        self.stand_up(stake, true, &heads.address);
        self.stand_up(stake, false, &tails.address);
        self.toss(Flip {
            player,
            rival: Some(rival),
            stake,
            heads: is_free,
            at: get_block_timepoint(),
            tag: tag(&player.address),
        });
    }

    /// Sends Stellar the flips it does not have yet, once play has stopped. Anyone may ask for it.
    pub fn save(&mut self) {
        self.keep_timer();
        let delegation = self.here().or_throw(CoinflipError::NotHere);
        let count = self.count.get();
        // Without a write if nothing goes out, as every coin that lands needs the count too.
        if count.flips > count.sent && count.is_due() {
            self.keep(delegation, count);
        }
    }

    /// When the players of this coin have to have opened their secrets, once `give_back` has set that. It's later if the session is away
    /// before then.
    pub fn ends(&self, player: &ContractAddress) -> Option<TimePoint> {
        let flip = self.in_the_air(player)?;
        self.ends_at(&flip, &self.timer.get())
    }

    /// Sees to the end of a coin that hasn't landed. Without an answer in time each side gets its stake back at once. With one,
    /// the players get `OPEN_MS` from now to open their secrets, and the timer ends the coin after that: whoever opened theirs
    /// gets both, or the bank if it is the rival, and if neither did each gets their own. If the timer doesn't, this does. If all
    /// secrets are there it lands. Anyone may ask for it.
    pub fn give_back(&mut self, player: &ContractAddress) {
        let is_back = self.keep_timer();
        let flip = self.in_the_air(player).or_throw(CoinflipError::NotLost);
        let random = self.config.get().random;
        let sealed = random.client().sealed(&get_current_address(), flip.tag);
        let sealed = sealed.or_throw(CoinflipError::NotLost);
        if sealed.answer.is_none() {
            let is_lost = *get_block_timepoint() >= *flip.at + LOST_MS * MS;
            ensure(is_lost, CoinflipError::NotLost);
            random.client().take_back(flip.tag);
            return self.end(flip, None, None);
        }
        if sealed.number().is_some() {
            return self.settle(flip);
        }
        let now = get_block_timepoint();
        let timer = self.timer.get();
        let Some(ends) = self.ends_at(&flip, &timer) else {
            self.waits.at_mut(&flip.tag).set_exclusive(&Wait {
                flip: flip.at,
                at: now,
                there: timer.there,
            });
            return self.look_at(&flip, TimePoint::new(*now + OPEN_MS * MS));
        };
        if now >= ends {
            return self.settle(flip);
        }
        // A call that fails would undo the start of the timer, and its note that the session is there.
        ensure(is_back, CoinflipError::NotLost);
    }
}

#[contract]
impl FlybyTick for Coinflip {
    fn flyby_tick(&mut self, _tag: u64) -> bool {
        let tasks = self.config.get().tasks;
        ensure(tasks == get_caller(), CoinflipError::NotAllowed);
        // Nothing here may fail, or the timer would be dropped, and with it all that wait for it.
        let now = get_block_timepoint();
        let mut timer = self.timer.get();
        let late = *now - *timer.ran;
        timer.sees(now);
        timer.ran = now;
        timer.alone = if late > LATE {
            EACH_TICK as u32
        } else {
            timer.alone.saturating_sub(1)
        };
        // This call is lost as a whole to one that changes the same in the same block, and runs again in a later one. What it doesn't come to
        // keeps its place, so each call that gets through takes the first coin out of the line, whatever others do.
        let each = if timer.alone > 0 { 1 } else { EACH_TICK };
        let until = (*now / SECOND).min(timer.done + CATCH_UP);
        let most = if late > LATE { WORK / LESS } else { WORK };
        let (mut over, mut work) = (Vec::new(), 0);
        while timer.done < until && over.len() < each && work < most {
            let (tag, at) = match self.due.at_mut(&(timer.done + 1)).try_consume() {
                Ok(coin) => coin,
                Err(e) if e.is_storage_missing() => {
                    timer.done += 1;
                    continue;
                }
                Err(_) => break,
            };
            work += 1;
            // It may have landed, and its player's next coin be in the air.
            let flip = self.flips.at(&tag).try_get().none_if_missing();
            let Some(flip) = flip.filter(|flip| flip.at == at) else {
                continue;
            };
            match self.ends_at(&flip, &timer) {
                Some(ends) if now < ends => {
                    work += 1;
                    self.look_at(&flip, ends);
                }
                Some(_) => {
                    work += 4;
                    over.push(flip);
                }
                None => {}
            }
        }
        for flip in over {
            if late > HELD_UP {
                self.look_at(&flip, TimePoint::new(*now + LATER));
            } else {
                self.settle(flip);
            }
        }
        self.timer.set_exclusive(&timer);
        true
    }
}

#[contract]
impl FlybyApp for Coinflip {
    fn flyby_receive(
        &mut self,
        delegation: u64,
        app: &StellarAddress,
        _key: Key,
        state: State,
        _data: Data,
    ) {
        let config = self.config.get();
        ensure(config.port == get_caller(), CoinflipError::NotAllowed);
        ensure(*app == config.home, CoinflipError::Stranger);
        self.keep_timer();
        ensure(self.here().is_none(), CoinflipError::NotHere);
        let count = Count::decode(&state).or_throw(CoinflipError::NotHere);
        self.coin.set_exclusive(&delegation);
        self.here.set_exclusive(&true);
        self.count.set_exclusive(&count);
    }

    /// The coin goes home when its owner asks for it on Stellar. One in the air still lands, and whoever waits can leave.
    fn flyby_release(&mut self, delegation: u64) {
        let port = self.config.get().port;
        ensure(
            get_caller() == port.client().operator(),
            CoinflipError::NotAllowed,
        );
        ensure(self.here() == Some(delegation), CoinflipError::NotHere);
        self.keep_timer();
        self.here.set_exclusive(&false);
        let count = self.count.get();
        // Exclusive, so a coin that lands in the same block is not missing on Stellar.
        self.count.set_exclusive(&count);
        port.client().release(delegation, count.encode());
    }
}

#[contract]
impl FlybyRandomApp for Coinflip {
    fn flyby_random(&mut self, tag: u64, value: [u8; 32]) {
        let random = self.config.get().random;
        ensure(random == get_caller(), CoinflipError::NotAllowed);
        self.keep_timer();
        let flip = self.flips.at(&tag).try_get().none_if_missing();
        self.land(flip.or_throw(CoinflipError::NotLost), value);
    }
}
