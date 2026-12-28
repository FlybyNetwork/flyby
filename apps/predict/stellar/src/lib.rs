//! Predict on Stellar: lends its market to a session, where the bets run, and keeps what the session tells of them.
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

/// The newest bets that are kept.
const KEPT: usize = 10;
/// The bytes of a bet, and those before the first one.
const BET: usize = 49;
const HEAD: usize = 56;

/// A bet that ended. Who made it stays on the session.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Bet {
    /// Later bets have higher ones.
    pub id: u64,
    /// When it ended, in Unix milliseconds. It ran for ten seconds.
    pub ends: u64,
    /// Whether it was on a higher price or on a lower one.
    pub up: bool,
    pub stake: i128,
    /// Bitcoin's price in dollars, with eight decimal places. The end is zero if there was none.
    pub start: u64,
    pub end: u64,
    /// Twice the stake for a win, nothing for a loss, and the stake for one whose price did not change or was missing.
    pub paid: i128,
}

/// The market as it was when the session last wrote it. Its operator signs it, and Stellar does not check it.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Market {
    /// All bets that ended so far, and how many of them were won and lost. The others gave the stake back.
    pub bets: u64,
    pub won: u64,
    pub lost: u64,
    /// What the market held as the latest bet ended, and how much of that was set aside for open bets: their stakes, and as
    /// much from the bank. In the token's smallest units. It holds more if somebody sent it some.
    pub held: i128,
    pub owed: i128,
    /// The newest bets that ended, newest first.
    pub latest: Vec<Bet>,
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

    /// The market as the session last wrote it, and nothing before the first bet ended.
    pub fn market(env: Env) -> Result<Option<Market>, Error> {
        let record = hub(&env).record(&env.current_contract_address(), &market(&env));
        decode(&record.map_or_else(|| stored(&env), |r| r.state))
    }

    pub fn flyby_undelegate(env: Env, key: Bytes, state: Bytes) -> Result<(), Error> {
        hub(&env).address.require_auth();
        if key != market(&env) {
            return Err(Error::BadState);
        }
        // One that comes back empty says nothing of the bets so far.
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
    let bytes: BytesN<{ HEAD + KEPT * BET }> = state.try_into().map_err(|_| Error::BadState)?;
    let bytes = bytes.to_array();
    let number = |at: usize| u64::from_be_bytes(bytes[at..at + 8].try_into().unwrap());
    let amount = |at: usize| match i128::from_be_bytes(bytes[at..at + 16].try_into().unwrap()) {
        amount if amount < 0 => Err(Error::BadState),
        amount => Ok(amount),
    };
    let mut latest = Vec::new(state.env());
    for at in (HEAD..bytes.len()).step_by(BET) {
        // Zeros stand for a bet there is not yet.
        if number(at) == 0 {
            break;
        }
        let (start, end) = (number(at + 16), number(at + 24));
        let stake = amount(at + 32)?;
        let up = match bytes[at + 48] {
            0 => false,
            1 => true,
            _ => return Err(Error::BadState),
        };
        latest.push_back(Bet {
            id: number(at),
            ends: number(at + 8),
            up,
            stake,
            start,
            end,
            paid: if end == 0 || end == start {
                stake
            } else if (end > start) == up {
                stake.checked_mul(2).ok_or(Error::BadState)?
            } else {
                0
            },
        });
    }
    Ok((!latest.is_empty()).then_some(Market {
        bets: number(0),
        won: number(8),
        lost: number(16),
        held: amount(24)?,
        owed: amount(40)?,
        latest,
    }))
}
