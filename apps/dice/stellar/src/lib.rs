//! Dice on Stellar: keeps everyone's score and the best rounds, and lends a score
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
/// Rows that are kept, so that somebody moves up when two of them become one.
const ROWS: u32 = 30;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Error {
    BadState = 1,
    NotAllowed = 2,
    /// The owner has not chosen a session yet.
    NoSession = 3,
    /// Another account has the user's place.
    Kept = 4,
}

/// Everything a player banked, and the most they banked in one round.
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
    /// The account that the user has put it under, if any.
    pub account: Option<Address>,
    pub best: u32,
}

#[contracttype]
enum Key {
    Hub,
    Owner,
    /// The operator and the contract on its session that rolls the dice.
    Session,
    Score(Address),
    /// The account that a user's place belongs to.
    Account(Address),
    /// The best place of all that an account's players had, also below the table.
    Best(Address),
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
        // Read in any case. A call may touch only what it did when simulated, and the score can
        // come home before it lands.
        let lent = stored(&env, &user);
        let record = hub(&env).record(&env.current_contract_address(), &key);
        let away = record.and_then(|record| decode(&record.state).ok());
        Ok(away.unwrap_or(lent))
    }

    /// The best rounds, best first, one for each player.
    pub fn table(env: Env) -> Vec<Place> {
        let rows = rows(&env);
        rows.slice(..PLACES.min(rows.len()))
    }

    /// The best round of a player, or of all the players of an account, whatever its place. Of a
    /// player with an account it is the account's, and the answer names that.
    pub fn best_of(env: Env, who: Address) -> Result<Place, Error> {
        let account = account_of(&env, &who);
        let theirs = best_of(&env, account.as_ref().unwrap_or(&who)).map_or(0, |place| place.best);
        let own = Self::score(env, who.clone())?.best;
        Ok(Place {
            user: who,
            account,
            best: theirs.max(own),
        })
    }

    /// Puts a player or an account back into the table with the best round that this contract has of
    /// them. Somebody can push others out with many keys and then make one place of their own. So
    /// anyone may ask for this, for anyone.
    pub fn offer(env: Env, who: Address) -> Result<(), Error> {
        let user = best_of(&env, &who).map_or(who, |place| place.user);
        let best = Self::score(env.clone(), user.clone())?.best;
        place(&env, user, best);
        Ok(())
    }

    pub fn flyby_undelegate(env: Env, key: Bytes, state: Bytes) -> Result<(), Error> {
        hub(&env).address.require_auth();
        let user = Address::from_xdr(&env, &key).map_err(|_| Error::BadState)?;
        store(&env, user, &state)
    }

    /// A player beat their own best round: `data` is its sum, then their address.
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
        place(&env, user, best);
        Ok(())
    }

    /// Puts the user's place, now and later, under an account. The account signs the call. The
    /// user, a key in a browser, has signed this contract's address and the account's. It is for
    /// good, or an account that had it once could use that signature again.
    pub fn keep(
        env: Env,
        user: Address,
        account: Address,
        signature: BytesN<64>,
    ) -> Result<(), Error> {
        account.require_auth();
        // An account's address is 12 bytes that say so, then its key.
        let key = user.clone().to_xdr(&env).slice(12..);
        let key: BytesN<32> = key.try_into().map_err(|_| Error::BadState)?;
        let mut signed = env.current_contract_address().to_xdr(&env);
        signed.append(&account.clone().to_xdr(&env));
        env.crypto().ed25519_verify(&key, &signed, &signature);
        if account_of(&env, &user).is_some_and(|kept| kept != account) {
            return Err(Error::Kept);
        }
        let slot = Key::Account(user.clone());
        env.storage().persistent().set(&slot, &account);
        // An action can be dropped, and with it a place.
        let best = Self::score(env.clone(), user.clone())?.best;
        place(&env, user, best);
        Ok(())
    }
}

fn rows(env: &Env) -> Vec<Place> {
    let rows = env.storage().instance().get(&Key::Table);
    rows.unwrap_or_else(|| Vec::new(env))
}

fn account_of(env: &Env, user: &Address) -> Option<Address> {
    let slot = Key::Account(user.clone());
    env.storage().persistent().get(&slot)
}

fn best_of(env: &Env, account: &Address) -> Option<Place> {
    let slot = Key::Best(account.clone());
    env.storage().persistent().get(&slot)
}

/// Gives a player their place on the table. An account has one, that of its best round.
fn place(env: &Env, user: Address, best: u32) {
    let account = account_of(env, &user);
    let mut new = Place {
        user: user.clone(),
        account: account.clone(),
        best,
    };
    let before = account.as_ref().and_then(|account| best_of(env, account));
    let known = before.as_ref().map_or(0, |place| place.best);
    if let Some(before) = before.filter(|_| known >= best) {
        new = before;
    }
    // Where they stand already, or others with as much would get ahead of them.
    let mut stands = None;
    let mut table = Vec::new(env);
    for old in rows(env).iter() {
        let is_theirs = old.user == user || (account.is_some() && old.account == account);
        if !is_theirs {
            table.push_back(old);
        } else if stands.is_none() && old.best >= new.best {
            stands = Some(table.len());
            new = Place {
                account: account.clone(),
                ..old
            };
        }
    }
    if new.best == 0 {
        return;
    }
    // Also if it is no better, as a better one can arrive before a call lands that was simulated.
    if let Some(account) = account {
        env.storage().persistent().set(&Key::Best(account), &new);
    }
    let below = table.iter().position(|place| place.best < new.best);
    let at = stands.or(below.map(|at| at as u32));
    table.insert(at.unwrap_or(table.len()), new);
    if table.len() > ROWS {
        table.pop_back();
    }
    env.storage().instance().set(&Key::Table, &table);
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
    let slot = Key::Score(user.clone());
    env.storage().persistent().set(&slot, &score);
    // An action can be dropped, and with it a place.
    place(env, user, score.best);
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
