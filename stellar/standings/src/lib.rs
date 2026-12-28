//! The half on Stellar of the games that keep their best players there: holds the standings and lends them to a session,
//! where the game is played.
#![no_std]

use flyby_stellar::HubClient;
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, Address, Bytes, BytesN, Env, Vec,
};

#[cfg(test)]
mod test;

/// A winner's bytes in the state a session commits: a player, then its score.
const WIN: u32 = 36;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Error {
    /// The room is already away on a session.
    Open = 1,
    BadState = 2,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Winner {
    /// The player's address on the engine.
    pub player: BytesN<32>,
    /// What the game ranks by: Holdfast's wins, or the most hundredths of an XLM that somebody got out of Outgrow with.
    pub score: u32,
}

#[contracttype]
enum Key {
    Hub,
    Host,
    Standings,
}

#[contract]
pub struct Standings;

#[contractimpl]
impl Standings {
    pub fn __constructor(env: Env, hub: Address, host: Address) {
        env.storage().instance().set(&Key::Hub, &hub);
        env.storage().instance().set(&Key::Host, &host);
    }

    /// Hands the room to a session.
    pub fn open(env: Env, operator: u32, engine_app: BytesN<32>) -> Result<u64, Error> {
        only_host(&env);
        let app = env.current_contract_address();
        if hub(&env).record(&app, &room(&env)).is_some() {
            return Err(Error::Open);
        }
        Ok(hub(&env).delegate(
            &app,
            &room(&env),
            &stored(&env),
            &operator,
            &engine_app,
            &Bytes::new(&env),
        ))
    }

    /// Asks the session to bring the room home.
    pub fn close(env: Env) -> u32 {
        only_host(&env);
        hub(&env).request_undelegation(&env.current_contract_address(), &room(&env))
    }

    /// Takes the room back from a session that did not answer `close`.
    pub fn rollback(env: Env) {
        only_host(&env);
        let state = hub(&env).rollback(&env.current_contract_address(), &room(&env));
        // A session can commit anything. If it is no standings, those it was lent stay.
        let _ = keep(&env, &state);
    }

    /// The best players, best first, as the session last committed them.
    pub fn standings(env: Env) -> Result<Vec<Winner>, Error> {
        let record = hub(&env).record(&env.current_contract_address(), &room(&env));
        decode(&env, &record.map_or_else(|| stored(&env), |r| r.state))
    }

    pub fn flyby_undelegate(env: Env, key: Bytes, state: Bytes) -> Result<(), Error> {
        hub(&env).address.require_auth();
        if key != room(&env) {
            return Err(Error::BadState);
        }
        keep(&env, &state)
    }
}

fn room(env: &Env) -> Bytes {
    Bytes::from_slice(env, b"room")
}

fn hub(env: &Env) -> HubClient<'_> {
    let storage = env.storage().instance();
    // Stellar archives a contract nobody renews: this gives it 30 more days.
    storage.extend_ttl(518_400 / 2, 518_400);
    let address: Address = storage.get(&Key::Hub).unwrap();
    HubClient::new(env, &address)
}

fn only_host(env: &Env) {
    let host: Address = env.storage().instance().get(&Key::Host).unwrap();
    host.require_auth();
}

fn stored(env: &Env) -> Bytes {
    let standings = env.storage().instance().get(&Key::Standings);
    standings.unwrap_or_else(|| Bytes::new(env))
}

/// An empty state says nothing of the standings so far, so those stay.
fn keep(env: &Env, state: &Bytes) -> Result<(), Error> {
    if !decode(env, state)?.is_empty() {
        env.storage().instance().set(&Key::Standings, state);
    }
    Ok(())
}

fn decode(env: &Env, state: &Bytes) -> Result<Vec<Winner>, Error> {
    if state.len() % WIN != 0 {
        return Err(Error::BadState);
    }
    let mut winners = Vec::new(env);
    for at in (0..state.len()).step_by(WIN as usize) {
        let player = state.slice(at..at + 32).try_into();
        let score: Result<BytesN<4>, _> = state.slice(at + 32..at + WIN).try_into();
        winners.push_back(Winner {
            player: player.map_err(|_| Error::BadState)?,
            score: u32::from_be_bytes(score.map_err(|_| Error::BadState)?.to_array()),
        });
    }
    Ok(winners)
}
