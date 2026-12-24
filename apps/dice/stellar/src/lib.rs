//! Dice on Stellar: keeps everyone's score and the best pots, and lends a score
//! to a session, where the dice roll.
#![no_std]

use flyby_stellar::HubClient;
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype,
    xdr::{FromXdr, ToXdr},
    Address, Bytes, BytesN, Env, Vec,
};

#[cfg(test)]
mod test;

/// Places on the table.
const PLACES: u32 = 10;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Error {
    BadState = 1,
    NotAllowed = 2,
    /// The owner has not chosen a session yet.
    NoSession = 3,
}

/// Everything a player banked, and the largest pot they banked at once.
#[contracttype]
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Score {
    pub total: u64,
    pub best: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Place {
    pub user: Address,
    pub best: u32,
}

#[contracttype]
enum Key {
    Hub,
    Owner,
    /// The operator and the contract on its session that rolls the dice.
    Session,
    Score(Address),
    Table,
}

#[contract]
pub struct Dice;

#[contractimpl]
impl Dice {
    pub fn __constructor(env: Env, hub: Address, owner: Address) {
        env.storage().instance().set(&Key::Hub, &hub);
        env.storage().instance().set(&Key::Owner, &owner);
    }

    /// Chooses where scores go. Whoever runs the session decides what becomes of
    /// them there, so this is not up to the user.
    pub fn set_session(env: Env, operator: u32, engine_app: BytesN<32>) {
        let owner: Address = env.storage().instance().get(&Key::Owner).unwrap();
        owner.require_auth();
        env.storage()
            .instance()
            .set(&Key::Session, &(operator, engine_app));
    }

    /// Hands the user's score to a session, where `player` may roll.
    pub fn delegate(env: Env, user: Address, player: BytesN<32>) -> Result<u64, Error> {
        user.require_auth();
        let session = env.storage().instance().get(&Key::Session);
        let (operator, engine_app): (u32, BytesN<32>) = session.ok_or(Error::NoSession)?;
        // The hub refuses a score that is away already.
        Ok(hub(&env).delegate(
            &env.current_contract_address(),
            &user.clone().to_xdr(&env),
            &encode(&env, &stored(&env, &user)),
            &operator,
            &engine_app,
            &player.into(),
        ))
    }

    /// Asks the session to bring the score home. A pot not banked is lost.
    pub fn request_undelegation(env: Env, user: Address) -> u32 {
        user.require_auth();
        hub(&env).request_undelegation(&env.current_contract_address(), &user.to_xdr(&env))
    }

    /// Takes the score back from a session that did not answer the request. A session can commit
    /// anything: if it is no score, the one it was lent stays.
    pub fn rollback(env: Env, user: Address) -> Result<(), Error> {
        user.require_auth();
        let state = hub(&env).rollback(&env.current_contract_address(), &user.clone().to_xdr(&env));
        store(&env, user, &state).or(Ok(()))
    }

    /// The score on Stellar: the last one banked while on a session.
    pub fn score(env: Env, user: Address) -> Result<Score, Error> {
        let key = user.clone().to_xdr(&env);
        match hub(&env).record(&env.current_contract_address(), &key) {
            Some(record) => decode(&record.state).or_else(|_| Ok(stored(&env, &user))),
            None => Ok(stored(&env, &user)),
        }
    }

    /// The largest pots banked at once, best first, one for each player.
    pub fn table(env: Env) -> Vec<Place> {
        let table = env.storage().instance().get(&Key::Table);
        table.unwrap_or_else(|| Vec::new(&env))
    }

    pub fn flyby_undelegate(env: Env, key: Bytes, state: Bytes) -> Result<(), Error> {
        hub(&env).address.require_auth();
        let user = Address::from_xdr(&env, &key).map_err(|_| Error::BadState)?;
        store(&env, user, &state)
    }

    /// A player beat their own best pot: `data` is the pot, then their address.
    pub fn flyby_action(env: Env, app: Address, data: Bytes) -> Result<(), Error> {
        hub(&env).address.require_auth();
        if app != env.current_contract_address() {
            return Err(Error::NotAllowed);
        }
        if data.len() < 4 {
            return Err(Error::BadState);
        }
        let best: BytesN<4> = data.slice(..4).try_into().map_err(|_| Error::BadState)?;
        let best = u32::from_be_bytes(best.to_array());
        let user = Address::from_xdr(&env, &data.slice(4..)).map_err(|_| Error::BadState)?;
        let mut table = Vec::new(&env);
        for place in Self::table(env.clone()).iter() {
            if place.user != user {
                table.push_back(place);
            } else if place.best >= best {
                return Ok(());
            }
        }
        let below = table.iter().position(|place| place.best < best);
        let at = below.map_or(table.len(), |at| at as u32);
        table.insert(at, Place { user, best });
        if table.len() > PLACES {
            table.pop_back();
        }
        env.storage().instance().set(&Key::Table, &table);
        Ok(())
    }
}

fn hub(env: &Env) -> HubClient<'_> {
    let storage = env.storage().instance();
    // Stellar archives a contract nobody renews: this gives it 30 more days.
    storage.extend_ttl(518_400 / 2, 518_400);
    let address: Address = storage.get(&Key::Hub).unwrap();
    HubClient::new(env, &address)
}

fn stored(env: &Env, user: &Address) -> Score {
    let score = env.storage().persistent().get(&Key::Score(user.clone()));
    score.unwrap_or_default()
}

fn store(env: &Env, user: Address, state: &Bytes) -> Result<(), Error> {
    let score = decode(state)?;
    env.storage().persistent().set(&Key::Score(user), &score);
    Ok(())
}

fn encode(env: &Env, score: &Score) -> Bytes {
    let mut state = Bytes::from_array(env, &score.total.to_be_bytes());
    state.extend_from_array(&score.best.to_be_bytes());
    state
}

fn decode(state: &Bytes) -> Result<Score, Error> {
    let bytes: BytesN<12> = state.try_into().map_err(|_| Error::BadState)?;
    let [a, b, c, d, e, f, g, h, best @ ..] = bytes.to_array();
    Ok(Score {
        total: u64::from_be_bytes([a, b, c, d, e, f, g, h]),
        best: u32::from_be_bytes(best),
    })
}
