//! Predict on Stellar: lends its market to a session, where the rounds run, and answers
//! other contracts with how the latest rounds ended.
#![no_std]

use flyby_stellar::HubClient;
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, Address, Bytes, BytesN, Env, Vec,
};

#[cfg(test)]
mod test;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Error {
    BadState = 1,
}

/// The newest rounds that are kept.
const KEPT: usize = 10;
/// The bytes of a round, and those before the first one.
const ROUND: usize = 57;
const HEAD: usize = 56;

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Outcome {
    Up = 0,
    Down = 1,
    /// Every stake can be claimed back.
    Void = 2,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Round {
    /// It ran from 30 seconds times one more than this after 1970, for 30 seconds.
    pub number: u64,
    /// Bitcoin's price in dollars, with eight decimal places. Zero for one that was missing.
    pub start: u64,
    pub end: u64,
    /// What was staked on each side.
    pub up: i128,
    pub down: i128,
    pub outcome: Outcome,
}

/// The market as it was when its newest round ended. The operator of its session signs it, and Stellar does not check it.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Market {
    /// All rounds so far that somebody had a stake in, and how many of them ended up and down. The others gave every stake back.
    pub played: u64,
    pub ups: u64,
    pub downs: u64,
    /// What the market held as the latest round ended, and what the stakes that nobody had claimed by then can take out, in
    /// the token's smallest units. It holds more if somebody sent it some, and what rounding leaves stays in both.
    pub held: i128,
    pub owed: i128,
    /// The latest of the rounds, newest first.
    pub rounds: Vec<Round>,
}

#[contracttype]
enum Key {
    Hub,
    Owner,
    Last,
}

#[contract]
pub struct Predict;

#[contractimpl]
impl Predict {
    pub fn __constructor(env: Env, hub: Address, owner: Address) {
        env.storage().instance().set(&Key::Hub, &hub);
        env.storage().instance().set(&Key::Owner, &owner);
    }

    /// Hands the market to a session. The hub refuses one that is away already.
    pub fn open(env: Env, operator: u32, engine_app: BytesN<32>) -> u64 {
        only_owner(&env);
        hub(&env).delegate(
            &env.current_contract_address(),
            &market(&env),
            &stored(&env),
            &operator,
            &engine_app,
            &Bytes::new(&env),
        )
    }

    /// Asks the session to bring the market home.
    pub fn close(env: Env) -> u32 {
        only_owner(&env);
        hub(&env).request_undelegation(&env.current_contract_address(), &market(&env))
    }

    /// Takes the market back from a session that did not answer `close`.
    pub fn rollback(env: Env) {
        only_owner(&env);
        let state = hub(&env).rollback(&env.current_contract_address(), &market(&env));
        // A session can commit anything. If it is no market, the one it was lent stays.
        if let Ok(Some(_)) = decode(&state) {
            env.storage().instance().set(&Key::Last, &state);
        }
    }

    /// The market as it last wrote it, and nothing before the first round.
    pub fn market(env: Env) -> Result<Option<Market>, Error> {
        let record = hub(&env).record(&env.current_contract_address(), &market(&env));
        decode(&record.map_or_else(|| stored(&env), |r| r.state))
    }

    /// How a round ended, if it is among the latest: for a contract that pays by it.
    pub fn round(env: Env, number: u64) -> Result<Option<Round>, Error> {
        let market = Self::market(env)?;
        Ok(market.and_then(|m| m.rounds.iter().find(|r| r.number == number)))
    }

    pub fn flyby_undelegate(env: Env, key: Bytes, state: Bytes) -> Result<(), Error> {
        hub(&env).address.require_auth();
        if key != market(&env) {
            return Err(Error::BadState);
        }
        // One that comes back empty says nothing of the rounds so far.
        if decode(&state)?.is_some() {
            env.storage().instance().set(&Key::Last, &state);
        }
        Ok(())
    }
}

fn market(env: &Env) -> Bytes {
    Bytes::from_slice(env, b"market")
}

fn hub(env: &Env) -> HubClient<'_> {
    let storage = env.storage().instance();
    // Stellar archives a contract nobody renews: this gives it 30 more days.
    storage.extend_ttl(518_400 / 2, 518_400);
    let address: Address = storage.get(&Key::Hub).unwrap();
    HubClient::new(env, &address)
}

fn only_owner(env: &Env) {
    let owner: Address = env.storage().instance().get(&Key::Owner).unwrap();
    owner.require_auth();
}

fn stored(env: &Env) -> Bytes {
    let last = env.storage().instance().get(&Key::Last);
    last.unwrap_or_else(|| Bytes::new(env))
}

fn decode(state: &Bytes) -> Result<Option<Market>, Error> {
    if state.is_empty() {
        return Ok(None);
    }
    let bytes: BytesN<{ HEAD + KEPT * ROUND }> = state.try_into().map_err(|_| Error::BadState)?;
    let bytes = bytes.to_array();
    let number = |at: usize| u64::from_be_bytes(bytes[at..at + 8].try_into().unwrap());
    let amount = |at: usize| match i128::from_be_bytes(bytes[at..at + 16].try_into().unwrap()) {
        amount if amount < 0 => Err(Error::BadState),
        amount => Ok(amount),
    };
    let mut rounds = Vec::new(state.env());
    for at in (HEAD..bytes.len()).step_by(ROUND) {
        // Zeros stand for a round there is not yet.
        if number(at) == 0 {
            break;
        }
        rounds.push_back(Round {
            number: number(at),
            start: number(at + 8),
            end: number(at + 16),
            up: amount(at + 24)?,
            down: amount(at + 40)?,
            outcome: match bytes[at + 56] {
                0 => Outcome::Up,
                1 => Outcome::Down,
                2 => Outcome::Void,
                _ => return Err(Error::BadState),
            },
        });
    }
    Ok((!rounds.is_empty()).then_some(Market {
        played: number(0),
        ups: number(8),
        downs: number(16),
        held: amount(24)?,
        owed: amount(40)?,
        rounds,
    }))
}
