//! One board for everybody: keeps the rounds that each side won, and lends them to a session, where people play.
#![no_std]

use flyby_stellar::{record, HubClient};
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, Address, Bytes, BytesN, Env,
};

pub mod record;
use record::Rounds;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Error {
    BadState = 1,
    /// A round that was played can't be taken back.
    GoesDown = 2,
}

#[contracttype]
enum Key {
    Hub,
    Owner,
    Rounds,
}

#[contract]
pub struct Board;

#[contractimpl]
impl Board {
    pub fn __constructor(env: Env, hub: Address, owner: Address) {
        env.storage().instance().set(&Key::Hub, &hub);
        env.storage().instance().set(&Key::Owner, &owner);
    }

    /// Lends the board to a session. Only the owner may, as whoever runs the session decides who wins.
    pub fn open(env: Env, operator: u32, engine_app: BytesN<32>) -> u64 {
        only_owner(&env);
        hub(&env).delegate_checked(
            &env.current_contract_address(),
            &board(&env),
            &stored(&env).to_state(&env),
            &operator,
            &engine_app,
            &Bytes::new(&env),
        )
    }

    /// Asks the session to give the board back.
    pub fn close(env: Env) -> u32 {
        only_owner(&env);
        hub(&env).request_undelegation(&env.current_contract_address(), &board(&env))
    }

    /// Takes it back from a session that didn't answer `close`.
    pub fn rollback(env: Env) -> Result<(), Error> {
        only_owner(&env);
        let state = hub(&env).rollback(&env.current_contract_address(), &board(&env));
        store(&env, &state)
    }

    /// As the session last committed them, or as they came home.
    pub fn rounds(env: Env) -> Result<Rounds, Error> {
        match hub(&env).record(&env.current_contract_address(), &board(&env)) {
            Some(record) => decode(&record.state),
            None => Ok(stored(&env)),
        }
    }

    /// Stellar refuses a commit that takes a round away.
    pub fn flyby_check(_env: Env, _key: Bytes, old: Bytes, new: Bytes) -> Result<(), Error> {
        let (old, new) = (decode(&old)?, decode(&new)?);
        if new.red < old.red || new.blue < old.blue || new.even < old.even {
            return Err(Error::GoesDown);
        }
        Ok(())
    }

    pub fn flyby_undelegate(env: Env, _key: Bytes, state: Bytes) -> Result<(), Error> {
        let hub: Address = env.storage().instance().get(&Key::Hub).unwrap();
        hub.require_auth();
        store(&env, &state)
    }
}

/// The key of the only record there is.
fn board(env: &Env) -> Bytes {
    Bytes::from_slice(env, b"board")
}

fn only_owner(env: &Env) {
    let owner: Address = env.storage().instance().get(&Key::Owner).unwrap();
    owner.require_auth();
}

/// Not for what the hub calls: a commit can't pay for the renewal.
fn hub(env: &Env) -> HubClient<'_> {
    let storage = env.storage().instance();
    // Stellar archives a contract nobody renews: this gives it 30 more days.
    storage.extend_ttl(518_400 / 2, 518_400);
    let address: Address = storage.get(&Key::Hub).unwrap();
    HubClient::new(env, &address)
}

fn stored(env: &Env) -> Rounds {
    let rounds = env.storage().instance().get(&Key::Rounds);
    rounds.unwrap_or(Rounds {
        red: 0,
        blue: 0,
        even: 0,
    })
}

fn store(env: &Env, state: &Bytes) -> Result<(), Error> {
    env.storage().instance().set(&Key::Rounds, &decode(state)?);
    Ok(())
}

fn decode(state: &Bytes) -> Result<Rounds, Error> {
    Rounds::from_state(state).ok_or(Error::BadState)
}

#[cfg(test)]
mod test;
