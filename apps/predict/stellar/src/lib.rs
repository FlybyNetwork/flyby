//! Predict on Stellar: lends its market to a session, where the rounds run, and
//! keeps the last result.
#![no_std]

use flyby_stellar::HubClient;
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, Address, Bytes, BytesN, Env,
};

#[cfg(test)]
mod test;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Error {
    BadState = 1,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Outcome {
    Up = 0,
    Down = 1,
    /// Everyone got their stake back.
    Void = 2,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Round {
    pub number: u64,
    /// Prices with eight decimal places; zero for one that was missing.
    pub start: u64,
    pub end: u64,
    /// What was staked on each side.
    pub up: i128,
    pub down: i128,
    pub outcome: Outcome,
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
        env.storage().instance().set(&Key::Last, &state);
    }

    /// The last round anyone had a stake in.
    pub fn last(env: Env) -> Result<Option<Round>, Error> {
        let record = hub(&env).record(&env.current_contract_address(), &market(&env));
        decode(&record.map_or_else(|| stored(&env), |r| r.state))
    }

    pub fn flyby_undelegate(env: Env, key: Bytes, state: Bytes) -> Result<(), Error> {
        hub(&env).address.require_auth();
        if key != market(&env) {
            return Err(Error::BadState);
        }
        decode(&state)?;
        env.storage().instance().set(&Key::Last, &state);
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

fn decode(state: &Bytes) -> Result<Option<Round>, Error> {
    if state.is_empty() {
        return Ok(None);
    }
    let bytes: BytesN<57> = state.try_into().map_err(|_| Error::BadState)?;
    let bytes = bytes.to_array();
    let number = |at: usize| u64::from_be_bytes(bytes[at..at + 8].try_into().unwrap());
    let stakes = |at: usize| i128::from_be_bytes(bytes[at..at + 16].try_into().unwrap());
    Ok(Some(Round {
        number: number(0),
        start: number(8),
        end: number(16),
        up: stakes(24),
        down: stakes(40),
        outcome: match bytes[56] {
            0 => Outcome::Up,
            1 => Outcome::Down,
            2 => Outcome::Void,
            _ => return Err(Error::BadState),
        },
    }))
}
