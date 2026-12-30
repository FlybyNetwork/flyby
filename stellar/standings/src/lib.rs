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
/// Both games keep this many players.
const PLACES: usize = 20;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Error {
    /// The room is already away on a session.
    Open = 1,
    BadState = 2,
    /// They are not best first, or a place has a lower score than before.
    GoesBack = 3,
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
        Ok(hub(&env).delegate_checked(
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
        // `flyby_check` let nothing through that cannot be read.
        let _ = keep(&env, &state);
    }

    /// The best players, best first, as the session last committed them.
    pub fn standings(env: Env) -> Result<Vec<Winner>, Error> {
        let record = hub(&env).record(&env.current_contract_address(), &room(&env));
        decode(&env, &record.map_or_else(|| stored(&env), |r| r.state))
    }

    /// The rule that Stellar holds a session to: 20 players at most, best first, and no place has a lower score than before.
    /// A player's own score only rises, and full standings let in only who has more than the last.
    pub fn flyby_check(_env: Env, _key: Bytes, old: Bytes, new: Bytes) -> Result<(), Error> {
        let (old, new) = (scores(&old)?, scores(&new)?);
        if !new.is_sorted_by(|a, b| a >= b) || new.iter().zip(&old).any(|(new, old)| new < old) {
            return Err(Error::GoesBack);
        }
        Ok(())
    }

    pub fn flyby_undelegate(env: Env, key: Bytes, state: Bytes) -> Result<(), Error> {
        only_hub(&env);
        if key != room(&env) {
            return Err(Error::BadState);
        }
        keep(&env, &state)
    }
}

fn room(env: &Env) -> Bytes {
    Bytes::from_slice(env, b"room")
}

/// For what the hub calls. It keeps this contract no longer, as that would cost more than an operator pays for a commit.
fn only_hub(env: &Env) {
    let hub: Address = env.storage().instance().get(&Key::Hub).unwrap();
    hub.require_auth();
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

/// By place, and None where nobody is.
fn scores(state: &Bytes) -> Result<[Option<u32>; PLACES], Error> {
    let mut bytes = [0; PLACES * WIN as usize];
    let length = state.len() as usize;
    if length > bytes.len() || state.len() % WIN != 0 {
        return Err(Error::BadState);
    }
    state.copy_into_slice(&mut bytes[..length]);
    let mut scores = [None; PLACES];
    for (score, winner) in scores
        .iter_mut()
        .zip(bytes[..length].chunks_exact(WIN as usize))
    {
        *score = Some(u32::from_be_bytes(winner[32..].try_into().unwrap()));
    }
    Ok(scores)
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
