//! Dice: push your luck. Each roll adds to a pot, a one loses it, and banking
//! moves it to the score, which goes to Stellar. Either ends a turn, and a round
//! has ten. Its Stellar half is `apps/dice/stellar`.
#![cfg_attr(not(feature = "dev"), no_std)]

use flyby_engine::*;
use thruput_sdk::storage::{Deletable, Map, Value};
use thruput_sdk::*;

thruput_sdk::declare_mock_contract!();

/// Turns in a round.
pub const TURNS: u32 = 10;

#[contract_exception]
pub enum DiceError {
    AlreadyInitialized = 1,
    NotAllowed = 2,
    /// The record came from a contract other than this game's on Stellar.
    Stranger = 3,
    /// This game is not on the session, or has gone home.
    NotHere = 4,
    BadState = 5,
    /// The last roll has not landed yet.
    StillRolling = 6,
    NothingToBank = 7,
}

#[contract_type]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Config {
    pub port: Address<FlybyPortClient>,
    /// The game's contract on Stellar.
    pub home: StellarAddress,
    pub random: Address<FlybyRandomClient>,
}

#[contract_type]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Game {
    pub player: ContractAddress,
    /// The player's address on Stellar, as the record's key has it.
    pub user: Key,
    /// Everything banked, and the most banked in one round.
    pub score: u64,
    pub best: u32,
    /// Turns that are over in this round, and what they banked.
    pub turns: u32,
    pub round: u32,
    pub pot: u32,
    pub rolling: bool,
}

/// How a roll landed, and what it left in the pot.
#[derive(Event, Clone, Debug)]
pub struct RollEvent {
    #[topic]
    pub delegation: u64,
    pub face: u32,
    pub pot: u32,
    /// What a one took.
    pub lost: u32,
}

#[thruput_sdk::storage]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Dice {
    config: Value<Config>,
    games: Map<u64, Value<Game>>,
}

/// The score and the best round, as Stellar keeps them.
fn encode(game: &Game) -> State {
    let mut bytes = [0; 12];
    bytes[..8].copy_from_slice(&game.score.to_be_bytes());
    bytes[8..].copy_from_slice(&game.best.to_be_bytes());
    let state = bytes.as_slice().try_into().ok();
    state.or_throw(DiceError::BadState)
}

/// Which side of the die a random value lands on.
pub fn face(value: &[u8; 32]) -> u32 {
    let [a, b, c, d, ..] = *value;
    1 + u32::from_be_bytes([a, b, c, d]) % 6
}

impl Dice {
    fn game(&self, delegation: u64) -> Option<Game> {
        self.games.at(&delegation).try_get().none_if_missing()
    }

    fn mine(&self, delegation: u64) -> Game {
        let game = self.game(delegation).or_throw(DiceError::NotHere);
        ensure(game.player == get_caller(), DiceError::NotAllowed);
        game
    }

    /// Exclusive, so a roll and a bank in one block cannot both count.
    fn put(&mut self, delegation: u64, game: &Game) {
        self.games.at_mut(&delegation).set_exclusive(game);
    }
}

#[contract(throws = DiceError, emits(RollEvent))]
impl Dice {
    pub fn initialize(&mut self, config: &Config) {
        ensure(
            self.config.try_get().none_if_missing().is_none(),
            DiceError::AlreadyInitialized,
        );
        self.config.set_exclusive(config);
    }

    pub fn play(&self, delegation: u64) -> Option<Game> {
        self.game(delegation)
    }

    /// Asks for a die. It lands in `flyby_random`, a few blocks later. With a `seed`
    /// from the player, nobody knows the face before they ask.
    pub fn roll(&mut self, delegation: u64, seed: [u8; 32]) {
        let mut game = self.mine(delegation);
        ensure(!game.rolling, DiceError::StillRolling);
        if game.turns == TURNS {
            [game.turns, game.round] = [0, 0];
        }
        game.rolling = true;
        self.put(delegation, &game);
        self.config.get().random.client().request(delegation, seed);
    }

    /// Moves the pot to the score, saves it on Stellar and ends the turn.
    pub fn bank(&mut self, delegation: u64) {
        let mut game = self.mine(delegation);
        ensure(!game.rolling, DiceError::StillRolling);
        ensure(game.pot > 0, DiceError::NothingToBank);
        let Config { port, home, .. } = self.config.get();
        game.score = game.score.saturating_add(game.pot as u64);
        game.round = game.round.saturating_add(game.pot);
        let record = game.round > game.best;
        game.best = game.best.max(game.round);
        game.turns += 1;
        game.pot = 0;
        self.put(delegation, &game);
        port.client().commit(delegation, encode(&game));
        if record {
            // For the table on Stellar: the round so far, then whose it is.
            let user = game.user.as_slice();
            let end = 4 + user.len();
            let mut data = [0; 132];
            data[..4].copy_from_slice(&game.best.to_be_bytes());
            data[4..end].copy_from_slice(user);
            let data = data[..end].try_into().ok();
            port.client()
                .act(delegation, &home, data.or_throw(DiceError::BadState));
        }
    }
}

#[contract]
impl FlybyApp for Dice {
    fn flyby_receive(
        &mut self,
        delegation: u64,
        app: &StellarAddress,
        key: Key,
        state: State,
        data: Data,
    ) {
        let config = self.config.get();
        ensure(config.port == get_caller(), DiceError::NotAllowed);
        ensure(*app == config.home, DiceError::Stranger);
        let state: Option<[u8; 12]> = state.as_slice().try_into().ok();
        let state = state.or_throw(DiceError::BadState);
        let player: Option<[u8; 32]> = data.as_slice().try_into().ok();
        self.put(
            delegation,
            &Game {
                player: ContractAddress::new(player.or_throw(DiceError::BadState)),
                user: key,
                score: u64::from_be_bytes(state[..8].try_into().unwrap()),
                best: u32::from_be_bytes(state[8..].try_into().unwrap()),
                turns: 0,
                round: 0,
                pot: 0,
                rolling: false,
            },
        );
    }

    /// A pot that was not banked is lost, and the round ends.
    fn flyby_release(&mut self, delegation: u64) {
        let port = self.config.get().port;
        let game = self.game(delegation).or_throw(DiceError::NotHere);
        let caller = get_caller();
        ensure(
            caller == game.player || caller == port.client().operator(),
            DiceError::NotAllowed,
        );
        self.games.at_mut(&delegation).delete_exclusive();
        port.client().release(delegation, encode(&game));
    }
}

#[contract]
impl FlybyRandomApp for Dice {
    fn flyby_random(&mut self, delegation: u64, value: [u8; 32]) {
        ensure(
            self.config.get().random == get_caller(),
            DiceError::NotAllowed,
        );
        // The game may have gone home while the die was in the air.
        let Some(mut game) = self.game(delegation) else {
            return;
        };
        let face = face(&value);
        let mut lost = 0;
        if face == 1 {
            [lost, game.pot] = [game.pot, 0];
            game.turns += 1;
        } else {
            game.pot = game.pot.saturating_add(face);
        }
        game.rolling = false;
        self.put(delegation, &game);
        log_event(&RollEvent {
            delegation,
            face,
            pot: game.pot,
            lost,
        });
    }
}
