//! Roulette: one table for everyone, with a single zero. The clock makes the rounds: chips go
//! down, bets close, and one random value lands the ball. Its Stellar half is `apps/roulette/stellar`.
//!
//! The number of a round has two parts. The operator's follows from its key, this contract's address and the round, and comes
//! out once bets are closed. The other is a Stellar ledger that closes after that. So nobody knows the number while they can
//! bet, the operator included, nor when it gives its part.
//!
//! A round's first bet has the bank set aside what a full table can win from it on one number, as only one lands. From
//! then on every spot has room for so many tokens of its own. So the tokens held always cover the bank and every bet that is
//! not collected yet.
//!
//! A bet takes room on its spot from the others until it is taken back. In the last seconds nothing can be taken back, so whoever
//! fills a spot to keep others off it plays for it, or leaves them that time.
#![cfg_attr(not(feature = "dev"), no_std)]

extern crate alloc;

use alloc::vec::Vec;
use flyby_engine::*;
use thruput_erc20_if::ERC20Client;
use thruput_sdk::crypto::sha256;
use thruput_sdk::storage::{Balance, Deletable, Map, Value};
use thruput_sdk::*;

thruput_sdk::declare_mock_contract!();

const MS: u64 = 1_000_000;
/// Round `n` begins `n` times this after 1970.
pub const ROUND_MS: u64 = 18_000;
/// It takes bets for this long, and spins for the rest.
pub const BETS_MS: u64 = 11_000;
/// In the last of it nothing is taken back.
pub const FIRM_MS: u64 = 3000;
/// This long after bets closed anyone can pay and delete what is left of a round that is over. A page does so for its own player at once.
pub const CLEAR_MS: u64 = 60_000;
/// If the operator's part is not out this long after bets closed, every bet of the round can go back.
pub const LOST_MS: u64 = 120_000;
/// Nor if no ledger was brought this long after it. Anyone can bring one. A short time would let the operator call a round
/// off that it does not like, by keeping them all out.
pub const LAND_MS: u64 = 3_600_000;
const DOLLAR: i128 = 10_000_000;
/// The smallest bet, in the token's smallest unit: ten cents.
pub const LEAST: i128 = DOLLAR / 10;
/// So many players can have the most on the same spot, if the bank is full. Of smaller bets, a spot takes more.
pub const SEATS: i128 = 20;
/// What the bank can lose to a player with the most on all six spots that a number wins on: the number, three of those
/// that pay double, a dozen and a column.
pub const SEAT: i128 = most(0) * 35 + 3 * most(37) + 2 * most(43) * 2;
/// A round gets no more than this part of the bank, so that one whose ball is stuck leaves room for the next.
const SHARE: i128 = 2;
/// The numbers 0 to 36, then red, black, odd, even, low, high, three dozens and three columns.
pub const SPOTS: u32 = 49;
/// How many numbers the table on Stellar remembers.
pub const KEPT: usize = 20;
const NONE: u8 = 255;
const SIZE: usize = 48 + KEPT + 32 + 32;
const REDS: [u8; 18] = [
    1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36,
];

#[contract_exception]
pub enum RouletteError {
    AlreadyInitialized = 1,
    NotAllowed = 2,
    /// The table came from a contract other than this one's on Stellar.
    Stranger = 3,
    /// The table is not on the session, or is here already.
    WrongTable = 4,
    /// The round takes no bets: not yet, or no longer.
    Closed = 5,
    BadAmount = 6,
    NoSuchSpot = 7,
    /// The bank has too little to open a round.
    BankTooSmall = 8,
    /// Bets are still open, the ball has not landed, or it still can.
    NotNow = 9,
    NothingToCollect = 10,
    /// It would make more than a player can have on one spot.
    TooMuch = 11,
    /// The others have bet all that the bank covers on this spot.
    SpotFull = 12,
}

#[contract_type]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Config {
    pub port: Address<FlybyPortClient>,
    /// The table's contract on Stellar.
    pub home: StellarAddress,
    pub tasks: Address<FlybyTasksClient>,
    pub random: Address<FlybyRandomClient>,
    pub token: Address<ERC20Client>,
}

#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stage {
    /// Bets are open, or the ball was not thrown yet.
    Waiting = 0,
    /// The number has been asked for.
    Rolling = 1,
    Landed = 2,
    /// Everyone gets their bets back.
    Void = 3,
}

/// The ball of a round that someone bet on.
#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Ball {
    pub stage: Stage,
    /// Where it landed, and 0 until then.
    pub number: u32,
}

#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Bet {
    pub spot: u32,
    pub amount: i128,
}

/// Whose bets to clear.
#[contract_type]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Left {
    pub player: ContractAddress,
    pub spots: Vec<u32>,
}

/// What lies on the table in a round.
#[contract_type]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Laid {
    pub round: u64,
    /// What everyone has on each spot.
    pub pots: Vec<i128>,
    /// How many accounts have a bet there.
    pub players: u32,
}

#[derive(Event, Clone, Debug)]
pub struct BetEvent {
    #[topic]
    pub round: u64,
    pub player: ContractAddress,
    pub spot: u32,
    pub amount: i128,
}

/// Part or all of a bet that its player took back while bets were open.
#[derive(Event, Clone, Debug)]
pub struct BackEvent {
    #[topic]
    pub round: u64,
    pub player: ContractAddress,
    pub spot: u32,
    pub amount: i128,
}

#[derive(Event, Clone, Debug)]
pub struct BallEvent {
    #[topic]
    pub round: u64,
    pub ball: Ball,
    /// All that was bet on it, and all it pays.
    pub staked: i128,
    pub paid: i128,
}

#[thruput_sdk::storage]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Roulette {
    config: Value<Config>,
    /// The delegation of the table.
    table: Value<u64>,
    /// False once the table has gone home.
    here: Value<bool>,
    /// What no bet can win yet.
    bank: Balance,
    /// How many times `SEAT` the bank has set aside, by round.
    seats: Map<u64, Balance>,
    /// The same for all rounds that are not over.
    aside: Balance,
    /// What the rounds that are over pay, and nobody collected yet.
    owed: Balance,
    /// What can still be bet, by round and spot. Balances, so any number of players can bet in one block.
    rooms: Map<(u64, u32), Balance>,
    balls: Map<u64, Value<Ball>>,
    /// By round and spot.
    bets: Map<(u64, u32), Map<ContractAddress, Balance>>,
    /// On how many spots each account has a bet, by round.
    spots: Map<u64, Map<ContractAddress, Balance>>,
    /// How many accounts have one, by round until its ball lands.
    players: Map<u64, Balance>,
    /// What lay there on the newest round that ended, as the ball still runs on every page then.
    laid: Value<Laid>,
    /// The table as Stellar keeps it.
    last: Value<State>,
    /// The operator's, which the random contract keeps for good. It can't be asked while it lands a ball.
    key: Value<[u8; 32]>,
}

fn now_ms() -> u64 {
    *get_block_timepoint() / MS
}

/// What the bets on a spot of a round are known by to the token. Until the ball lands they count as the stakes they are.
fn tag(round: u64, spot: u32) -> u64 {
    round * 64 + spot as u64
}

/// What a bet pays back in all for each token on it, if it wins.
pub fn pays(spot: u32) -> i128 {
    match spot {
        0..=36 => 36,
        37..=42 => 2,
        _ => 3,
    }
}

/// The most that a player can have on a spot in one round: 50 dollars on a number, 100 on any other.
pub const fn most(spot: u32) -> i128 {
    match spot {
        0..=36 => 50 * DOLLAR,
        _ => 100 * DOLLAR,
    }
}

/// Whether a spot wins when the ball lands on `number`.
pub fn wins(spot: u32, number: u32) -> bool {
    match spot {
        0..=36 => spot == number,
        _ if number == 0 => false,
        37 => REDS.contains(&(number as u8)),
        38 => !REDS.contains(&(number as u8)),
        39 => number % 2 == 1,
        40 => number.is_multiple_of(2),
        41 => number <= 18,
        42 => number > 18,
        43..=45 => (number - 1) / 12 == spot - 43,
        _ => (number - 1) % 3 == spot - 46,
    }
}

/// The number a random value lands on. 2^64 is so much more than 37 that none is likelier.
pub fn number(value: &[u8; 32]) -> u32 {
    let [a, b, c, d, e, f, g, h, ..] = *value;
    (u64::from_be_bytes([a, b, c, d, e, f, g, h]) % 37) as u32
}

/// The SHA-256 of what a round's number came from. The value is a hash of the operator's part, which no other proof for this
/// round and key can have, and of the ledger.
pub fn digest(table: &ContractAddress, round: u64, key: &[u8; 32], value: &[u8; 32]) -> [u8; 32] {
    let mut bytes = [0; 120];
    bytes[..16].copy_from_slice(b"flyby_roulette/2");
    bytes[16..48].copy_from_slice(table.as_slice());
    bytes[48..56].copy_from_slice(&round.to_be_bytes());
    bytes[56..88].copy_from_slice(key);
    bytes[88..].copy_from_slice(value);
    *sha256(&bytes)
}

/// What Stellar keeps.
struct Table {
    spins: u64,
    /// The newest round whose ball landed, what was bet on it, and what it paid.
    round: u64,
    staked: i128,
    paid: i128,
    /// The latest numbers, newest first.
    numbers: [u8; KEPT],
    /// Of the newest round.
    digest: [u8; 32],
    /// All that is the bank's, also what it has set aside, and what players have not collected yet of the rounds that are over.
    /// The rest of what the contract holds are the bets of rounds that are not.
    bank: i128,
    owed: i128,
}

impl Table {
    /// A table that was never played on is empty.
    fn decode(state: &State) -> Self {
        let bytes = <&[u8; SIZE]>::try_from(state.as_slice());
        let Ok(bytes) = bytes else {
            return Table {
                spins: 0,
                round: 0,
                staked: 0,
                paid: 0,
                numbers: [NONE; KEPT],
                digest: [0; 32],
                bank: 0,
                owed: 0,
            };
        };
        let whole = |at: usize| u64::from_be_bytes(core::array::from_fn(|i| bytes[at + i]));
        let amount = |at: usize| i128::from_be_bytes(core::array::from_fn(|i| bytes[at + i]));
        Table {
            spins: whole(0),
            round: whole(8),
            staked: amount(16),
            paid: amount(32),
            numbers: core::array::from_fn(|i| bytes[48 + i]),
            digest: core::array::from_fn(|i| bytes[48 + KEPT + i]),
            bank: amount(80 + KEPT),
            owed: amount(96 + KEPT),
        }
    }

    fn encode(&self) -> State {
        let mut bytes = [0; SIZE];
        bytes[..8].copy_from_slice(&self.spins.to_be_bytes());
        bytes[8..16].copy_from_slice(&self.round.to_be_bytes());
        bytes[16..32].copy_from_slice(&self.staked.to_be_bytes());
        bytes[32..48].copy_from_slice(&self.paid.to_be_bytes());
        bytes[48..48 + KEPT].copy_from_slice(&self.numbers);
        bytes[48 + KEPT..80 + KEPT].copy_from_slice(&self.digest);
        bytes[80 + KEPT..96 + KEPT].copy_from_slice(&self.bank.to_be_bytes());
        bytes[96 + KEPT..].copy_from_slice(&self.owed.to_be_bytes());
        let state = bytes.as_slice().try_into().ok();
        state.or_throw(RouletteError::WrongTable)
    }
}

impl Roulette {
    fn stage(&self, round: u64) -> Option<Stage> {
        self.ball(round).map(|ball| ball.stage)
    }

    fn here(&self) -> Option<u64> {
        let here = self.here.try_get().none_if_missing().unwrap_or(false);
        here.then(|| self.table.get())
    }

    /// Whether nobody can add to the bets on `round` any more, or take any back.
    fn is_closed(round: u64) -> bool {
        now_ms() >= round * ROUND_MS + BETS_MS
    }

    /// Has the ball thrown when the bets of `round` close, unless that is set already.
    fn set_timer(&self, round: u64) {
        let tasks = self.config.get().tasks.client();
        if tasks.task(&get_current_address(), round).is_none() {
            let left = (round * ROUND_MS + BETS_MS).saturating_sub(now_ms());
            tasks.schedule(round, left.max(50) as u32, 1);
        }
    }

    /// Forgets a round if all bets on it were taken back: what the bank set aside is free again, and no ball is thrown.
    fn forget(&mut self, round: u64) -> bool {
        if self.players.at(&round).get() > 0 {
            return false;
        }
        let seats = self.seats.at(&round).get();
        for spot in 0..SPOTS {
            self.rooms.at_mut(&(round, spot)).delete_exclusive();
        }
        self.seats.at_mut(&round).delete_exclusive();
        self.players.at_mut(&round).delete_exclusive();
        self.balls.at_mut(&round).delete_exclusive();
        self.free(seats);
        self.bank.increase(seats * SEAT);
        true
    }

    /// Notes that a round for which the bank set so much aside is over.
    fn free(&mut self, seats: i128) {
        self.aside
            .try_decrease(seats)
            .or_throw(RouletteError::BankTooSmall);
    }

    /// The table with the amounts as they are now.
    fn counted(&self, table: Table) -> State {
        Table {
            bank: self.bank.get() + self.aside.get() * SEAT,
            owed: self.owed.get(),
            ..table
        }
        .encode()
    }

    /// Pays a player what their bets on these spots won, and deletes them. Tells how many there were.
    fn settle(&mut self, round: u64, player: &ContractAddress, spots: &[u32]) -> i128 {
        let ball = self.ball(round).or_throw(RouletteError::NothingToCollect);
        let token = self.config.get().token;
        let (mut found, mut due) = (0, 0);
        for spot in spots {
            ensure(*spot < SPOTS, RouletteError::NoSuchSpot);
            let mut bets = self.bets.at_mut(&(round, *spot));
            let mut bet = bets.at_mut(player);
            let amount = bet.get();
            if amount == 0 {
                continue;
            }
            found += 1;
            bet.delete_exclusive();
            let won = match ball.stage {
                Stage::Landed if wins(*spot, ball.number) => amount * pays(*spot),
                Stage::Landed => 0,
                Stage::Void => amount,
                _ => throw(RouletteError::NotNow),
            };
            due += won;
            if won > 0 {
                FlybyTokenClient::new(&token).hold_for(tag(round, *spot), player, 0);
            }
        }
        if found > 0 {
            self.leave(round, player, found);
        }
        if due > 0 {
            self.owed
                .try_decrease(due)
                .or_throw(RouletteError::NothingToCollect);
            token.client().transfer(player, due);
        }
        found
    }

    /// Notes that a player's bets on so many spots are gone, and tells whether those were the last.
    fn leave(&mut self, round: u64, player: &ContractAddress, gone: i128) -> bool {
        let mut all = self.spots.at_mut(&round);
        let mut spots = all.at_mut_exclusive(player);
        let is_last = spots.get() == gone;
        if is_last {
            spots.delete_exclusive();
        } else {
            spots
                .try_decrease(gone)
                .or_throw(RouletteError::NothingToCollect);
        }
        is_last
    }

    /// Asks for the number, once.
    fn throw(&mut self, round: u64) {
        if self.forget(round) {
            return;
        }
        self.balls.at_mut(&round).set_exclusive(&Ball {
            stage: Stage::Rolling,
            number: 0,
        });
        // Nothing of the bets goes into it, or whoever bets last could choose among the operator's parts, if they have its key.
        let random = self.config.get().random.client();
        random.request_ledger(round, [0; 32]);
    }

    /// Whether the ball was not thrown, or can't land any more. Gives up its request then.
    fn is_stuck(&self, round: u64) -> bool {
        match self.stage(round) {
            Some(Stage::Waiting) => true,
            Some(Stage::Rolling) => {
                let random = self.config.get().random.client();
                let answer = random.take_back(round).answer;
                answer.is_none_or(|answer| now_ms() >= answer.at + LAND_MS)
            }
            _ => false,
        }
    }

    /// Whether the time in which the ball of `round` can be thrown, and the operator's part come out, is over.
    fn is_over(round: u64) -> bool {
        now_ms() >= round * ROUND_MS + BETS_MS + LOST_MS
    }

    /// Has the bank set aside what the bets of `round` can win. Of several first bets in one block one gets through, and
    /// the engine tries the others again in the next, where the round is open.
    fn open(&mut self, round: u64) {
        let seats = (self.bank.get() / SHARE / SEAT).min(SEATS);
        ensure(seats > 0, RouletteError::BankTooSmall);
        self.bank
            .try_decrease(seats * SEAT)
            .or_throw(RouletteError::BankTooSmall);
        self.seats.at_mut(&round).increase(seats);
        self.aside.increase(seats);
        for spot in 0..SPOTS {
            self.rooms
                .at_mut(&(round, spot))
                .increase(seats * most(spot));
        }
        self.balls.at_mut(&round).set_exclusive(&Ball {
            stage: Stage::Waiting,
            number: 0,
        });
        self.set_timer(round);
    }

    /// Ends a round: what its bets cannot win any more goes back to the bank.
    fn end(&mut self, round: u64, value: Option<[u8; 32]>) {
        let landed = value.as_ref().map(number);
        let mut ball = self.balls.at(&round).get();
        (ball.stage, ball.number) = match landed {
            Some(number) => (Stage::Landed, number),
            None => (Stage::Void, 0),
        };
        let seats = self.seats.at(&round).get();
        let laid = self.laid(round);
        let token = FlybyTokenClient::new(&self.config.get().token);
        let (mut staked, mut paid) = (0, 0);
        for (spot, pot) in (0..SPOTS).zip(laid.pots.iter().copied()) {
            self.rooms.at_mut(&(round, spot)).delete_exclusive();
            staked += pot;
            let times = match landed {
                Some(number) if wins(spot, number) => pays(spot),
                Some(_) => 0,
                None => 1,
            };
            paid += pot * times;
            if pot > 0 && times != 1 {
                token.hold_times(tag(round, spot), times as u32);
            }
        }
        self.balls.at_mut(&round).set_exclusive(&ball);
        self.seats.at_mut(&round).delete_exclusive();
        self.players.at_mut(&round).delete_exclusive();
        let newest = self.laid.try_get().none_if_missing();
        if newest.is_none_or(|newest| newest.round < round) {
            self.laid.set_exclusive(&laid);
        }
        self.free(seats);
        self.bank.increase(seats * SEAT + staked - paid);
        self.owed.increase(paid);
        log_event(&BallEvent {
            round,
            ball,
            staked,
            paid,
        });
        let (Some(value), Some(delegation)) = (value, self.here()) else {
            return;
        };
        let mut table = Table::decode(&self.last.get());
        table.spins += 1;
        // Balls can land out of turn, and Stellar keeps the newest round.
        if round > table.round {
            (table.round, table.staked, table.paid) = (round, staked, paid);
            table.numbers.rotate_right(1);
            table.numbers[0] = number(&value) as u8;
            table.digest = digest(&get_current_address(), round, &self.key.get(), &value);
        }
        let state = self.counted(table);
        self.last.set_exclusive(&state);
        self.config.get().port.client().commit(delegation, state);
    }
}

#[contract(throws = RouletteError, emits(BetEvent, BackEvent, BallEvent))]
impl Roulette {
    pub fn initialize(&mut self, config: &Config) {
        ensure(
            self.config.try_get().none_if_missing().is_none(),
            RouletteError::AlreadyInitialized,
        );
        self.config.set_exclusive(config);
    }

    /// The table as Stellar has it or soon will, and nothing while it is not here.
    pub fn table(&self) -> Option<State> {
        self.here().map(|_| self.last.get())
    }

    pub fn bank(&self) -> i128 {
        self.bank.get()
    }

    /// What players won or get back from rounds that are over, and have not collected yet.
    pub fn owed(&self) -> i128 {
        self.owed.get()
    }

    /// The ball of a round, once someone bet on it. None if they took it all back.
    pub fn ball(&self, round: u64) -> Option<Ball> {
        self.balls.at(&round).try_get().none_if_missing()
    }

    /// What lies on the table in a round, or did when its ball landed, until a newer one lands.
    pub fn laid(&self, round: u64) -> Laid {
        let seats = self.seats.at(&round).get();
        let ended = self.laid.try_get().none_if_missing();
        if let Some(ended) = ended.filter(|ended| seats == 0 && ended.round == round) {
            return ended;
        }
        let pots = (0..SPOTS)
            .map(|spot| seats * most(spot) - self.rooms.at(&(round, spot)).get())
            .collect();
        let players = self.players.at(&round).get() as u32;
        Laid {
            round,
            pots,
            players,
        }
    }

    /// What a player has on each spot of a round, and has not collected.
    pub fn bets_of(&self, round: u64, player: &ContractAddress) -> Vec<i128> {
        (0..SPOTS)
            .map(|spot| self.bets.at(&(round, spot)).at(player).get())
            .collect()
    }

    /// Adds to the bank. Nobody can take it out again.
    pub fn fund(&mut self, amount: i128) {
        ensure(amount > 0, RouletteError::BadAmount);
        self.bank.increase(amount);
        let token = self.config.get().token;
        token
            .client()
            .transfer_from(&get_caller(), &get_current_address(), amount);
    }

    /// Bets on spots of the round that is open: on all of them or on none.
    pub fn bet(&mut self, round: u64, bets: &Vec<Bet>) {
        ensure(self.here().is_some(), RouletteError::WrongTable);
        let now = now_ms();
        ensure(
            round == now / ROUND_MS && !Self::is_closed(round),
            RouletteError::Closed,
        );
        ensure(!bets.is_empty(), RouletteError::BadAmount);
        match self.stage(round) {
            Some(stage) => ensure(stage == Stage::Waiting, RouletteError::Closed),
            None => self.open(round),
        }
        let player = get_caller();
        let token = self.config.get().token;
        let (mut staked, mut more) = (0, 0);
        for Bet { spot, amount } in bets.iter().copied() {
            ensure(spot < SPOTS, RouletteError::NoSuchSpot);
            ensure(amount >= LEAST, RouletteError::BadAmount);
            let mut all = self.bets.at_mut(&(round, spot));
            // Exclusive, as two bets in one block would not see each other and could pass the limit.
            let mut mine = all.at_mut_exclusive(&player);
            ensure(amount <= most(spot) - mine.get(), RouletteError::TooMuch);
            more += (mine.get() == 0) as i128;
            mine.increase(amount);
            FlybyTokenClient::new(&token).hold_for(tag(round, spot), &player, mine.get());
            // Bets in one block all see the same room. The engine checks their sum when the block
            // commits, and drops any that do not fit.
            self.rooms
                .at_mut(&(round, spot))
                .try_decrease(amount)
                .or_throw(RouletteError::SpotFull);
            staked += amount;
            log_event(&BetEvent {
                round,
                player,
                spot,
                amount,
            });
        }
        let mut all = self.spots.at_mut(&round);
        // Exclusive, or two first bets in one block would count as two players.
        let mut spots = all.at_mut_exclusive(&player);
        if spots.get() == 0 {
            self.players.at_mut(&round).increase(1);
        }
        spots.increase(more);
        token
            .client()
            .transfer_from(&player, &get_current_address(), staked);
    }

    /// Gives the caller back so much of their own bet on a spot, until `FIRM_MS` before bets close. What is left is nothing or a bet.
    pub fn take_back(&mut self, round: u64, spot: u32, amount: i128) {
        ensure(
            now_ms() + FIRM_MS < round * ROUND_MS + BETS_MS
                && self.stage(round) == Some(Stage::Waiting),
            RouletteError::Closed,
        );
        ensure(spot < SPOTS, RouletteError::NoSuchSpot);
        let player = get_caller();
        let mut all = self.bets.at_mut(&(round, spot));
        let mut mine = all.at_mut_exclusive(&player);
        let left = mine.get() - amount;
        ensure(
            amount > 0 && (left == 0 || left >= LEAST),
            RouletteError::BadAmount,
        );
        if left == 0 {
            mine.delete_exclusive();
            if self.leave(round, &player, 1) {
                self.players
                    .at_mut(&round)
                    .try_decrease(1)
                    .or_throw(RouletteError::BadAmount);
            }
        } else {
            mine.try_decrease(amount).or_throw(RouletteError::BadAmount);
        }
        // What the bank set aside stays aside, so the room is there again for anyone.
        self.rooms.at_mut(&(round, spot)).increase(amount);
        log_event(&BackEvent {
            round,
            player,
            spot,
            amount,
        });
        let token = self.config.get().token;
        token.client().transfer(&player, amount);
        FlybyTokenClient::new(&token).hold_for(tag(round, spot), &player, left);
    }

    /// Throws the ball of a round whose bets are closed, should the timer not have done it.
    pub fn spin(&mut self, round: u64) {
        ensure(
            self.stage(round) == Some(Stage::Waiting)
                && Self::is_closed(round)
                && !Self::is_over(round),
            RouletteError::NotNow,
        );
        self.throw(round);
    }

    /// Gives all bets of a round back whose ball never landed.
    pub fn void(&mut self, round: u64) {
        ensure(
            Self::is_over(round) && self.is_stuck(round),
            RouletteError::NotNow,
        );
        self.end(round, None);
    }

    /// Pays the caller what their bets on these spots won, and deletes them. Bets that lost can
    /// be deleted too, so that they take up no storage.
    pub fn collect(&mut self, round: u64, spots: &Vec<u32>) {
        let found = self.settle(round, &get_caller(), spots);
        ensure(found > 0, RouletteError::NothingToCollect);
    }

    /// The same for players who have not done so `CLEAR_MS` after bets closed. Anyone may ask for it, and the players are paid.
    /// The table pays for the storage of every bet until it is gone.
    pub fn clear(&mut self, round: u64, left: &Vec<Left>) {
        let from = round * ROUND_MS + BETS_MS + CLEAR_MS;
        ensure(now_ms() >= from, RouletteError::NotNow);
        let mut found = 0;
        for Left { player, spots } in left {
            found += self.settle(round, player, spots);
        }
        ensure(found > 0, RouletteError::NothingToCollect);
    }
}

#[contract]
impl FlybyApp for Roulette {
    fn flyby_receive(
        &mut self,
        delegation: u64,
        app: &StellarAddress,
        _key: Key,
        state: State,
        _data: Data,
    ) {
        let config = self.config.get();
        ensure(config.port == get_caller(), RouletteError::NotAllowed);
        ensure(*app == config.home, RouletteError::Stranger);
        ensure(self.here().is_none(), RouletteError::WrongTable);
        let is_ours = state.is_empty() || state.len() == SIZE;
        ensure(is_ours, RouletteError::WrongTable);
        self.table.set_exclusive(&delegation);
        self.here.set_exclusive(&true);
        self.last.set_exclusive(&state);
        self.key.set_exclusive(&config.random.client().key());
    }

    /// The table goes home when its owner asks for it on Stellar. A ball in the air still lands,
    /// and a round that was still waiting is thrown, so that every bet can be collected here.
    fn flyby_release(&mut self, delegation: u64) {
        let port = self.config.get().port;
        ensure(
            get_caller() == port.client().operator(),
            RouletteError::NotAllowed,
        );
        ensure(self.here() == Some(delegation), RouletteError::WrongTable);
        self.here.set_exclusive(&false);
        let last = self.last.get();
        // Some of what the last ball paid may be collected by now.
        let state = if last.is_empty() {
            last
        } else {
            self.counted(Table::decode(&last))
        };
        port.client().release(delegation, state);
    }
}

#[contract]
impl FlybyTick for Roulette {
    /// Throws the ball when bets close.
    fn flyby_tick(&mut self, round: u64) -> bool {
        let tasks = self.config.get().tasks;
        ensure(tasks == get_caller(), RouletteError::NotAllowed);
        if self.stage(round) == Some(Stage::Waiting) {
            // It comes again if it was early.
            ensure(Self::is_closed(round), RouletteError::NotNow);
            if Self::is_over(round) {
                self.end(round, None);
            } else {
                self.throw(round);
            }
        }
        false
    }
}

#[contract]
impl FlybyRandomApp for Roulette {
    fn flyby_random(&mut self, round: u64, value: [u8; 32]) {
        let random = self.config.get().random;
        ensure(random == get_caller(), RouletteError::NotAllowed);
        let is_rolling = self.stage(round) == Some(Stage::Rolling);
        ensure(is_rolling, RouletteError::NotNow);
        self.end(round, Some(value));
    }
}
