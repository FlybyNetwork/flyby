//! Exchange on Stellar: lends the record of a market to a session, where the market is, and answers other
//! contracts with what the market last wrote to it.
#![no_std]

use flyby_stellar::HubClient;
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, token::TokenClient, Address, Bytes,
    BytesN, Env,
};

#[cfg(test)]
mod test;

/// How far the clocks here and on the session can be apart, in seconds. A ledger's time may be a minute ahead.
const APART: u64 = 120;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Error {
    BadState = 1,
    /// Its open offers could take back more than it holds.
    OwesTooMuch = 2,
    /// It says that it holds more of a token than the hub has for all sessions.
    NotBacked = 3,
    /// It has fewer trades than before, or is from an earlier time.
    GoesBack = 4,
    /// It is from a time that has not come yet.
    TooNew = 5,
}

/// A market as it was at `at`. The operator of its session signs it, and Stellar checks only what `check` says. Amounts are in the
/// smallest units of the two tokens, and a price is what 10,000,000 units of the base token cost in units of the quote
/// token. What is not known is 0. Times are in Unix seconds. Do not settle anything by the prices or the volume: one person
/// with two accounts can set them. A new session has a new record elsewhere and this one stays as it was, so check `at`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Market {
    pub at: u64,
    /// Since when `high`, `low` and `volume` are counted. A save that the next one overtook never came here, and then this
    /// is later than the `at` before.
    pub from: u64,
    /// All trades so far, without those that a rollback lost.
    pub trades: u64,
    /// When the newest trade was.
    pub last_at: u64,
    /// The price of the newest trade.
    pub last: i128,
    pub high: i128,
    pub low: i128,
    /// Of the base token.
    pub volume: i128,
    /// The best offers.
    pub bid: i128,
    pub ask: i128,
    /// What the market holds of each token, and what its open offers would take back.
    pub base_held: i128,
    pub base_owed: i128,
    pub quote_held: i128,
    pub quote_owed: i128,
}

#[contracttype]
enum Key {
    Hub,
    Owner,
    /// The token that is traded, and the one it is paid with.
    Tokens,
    Last,
}

#[contract]
pub struct Exchange;

#[contractimpl]
impl Exchange {
    pub fn __constructor(env: Env, hub: Address, owner: Address, base: Address, quote: Address) {
        env.storage().instance().set(&Key::Hub, &hub);
        env.storage().instance().set(&Key::Owner, &owner);
        env.storage().instance().set(&Key::Tokens, &(base, quote));
    }

    /// Hands the record to a market on a session. The hub refuses one that is away already.
    pub fn open(env: Env, operator: u32, engine_app: BytesN<32>) -> u64 {
        only_owner(&env);
        hub(&env).delegate_checked(
            &env.current_contract_address(),
            &record(&env),
            &stored(&env),
            &operator,
            &engine_app,
            &Bytes::new(&env),
        )
    }

    /// Asks the session to bring the record home.
    pub fn close(env: Env) -> u32 {
        only_owner(&env);
        hub(&env).request_undelegation(&env.current_contract_address(), &record(&env))
    }

    /// Takes the record back from a session that did not answer `close`.
    pub fn rollback(env: Env) {
        only_owner(&env);
        let state = hub(&env).rollback(&env.current_contract_address(), &record(&env));
        // It is empty if the market never wrote to it.
        if let Ok(Some(_)) = decode(&state) {
            env.storage().instance().set(&Key::Last, &state);
        }
    }

    /// The market as it last wrote it, and nothing before the first time.
    pub fn market(env: Env) -> Result<Option<Market>, Error> {
        let lent = hub(&env).record(&env.current_contract_address(), &record(&env));
        decode(&lent.map_or_else(|| stored(&env), |r| r.state))
    }

    /// The rules that Stellar holds a session to.
    pub fn flyby_check(env: Env, _key: Bytes, old: Bytes, new: Bytes) -> Result<(), Error> {
        let new = decode(&new)?.ok_or(Error::BadState)?;
        let hub = hub(&env).address;
        let tokens: (Address, Address) = env.storage().instance().get(&Key::Tokens).unwrap();
        let backing = |token| TokenClient::new(&env, token).balance(&hub);
        let backed = (backing(&tokens.0), backing(&tokens.1));
        check(
            &new,
            decode(&old)?.as_ref(),
            backed,
            env.ledger().timestamp(),
        )
    }

    pub fn flyby_undelegate(env: Env, key: Bytes, state: Bytes) -> Result<(), Error> {
        hub(&env).address.require_auth();
        if key != record(&env) {
            return Err(Error::BadState);
        }
        // One that comes back empty says nothing of the market so far.
        if decode(&state)?.is_some() {
            env.storage().instance().set(&Key::Last, &state);
        }
        Ok(())
    }
}

fn record(env: &Env) -> Bytes {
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

/// `backing` is what the hub really has of the two tokens, for every session. What it has for this one alone only the hub
/// knows, and Stellar lets no contract call one that is calling it.
fn check(
    new: &Market,
    old: Option<&Market>,
    (base, quote): (i128, i128),
    now: u64,
) -> Result<(), Error> {
    if new.base_owed > new.base_held || new.quote_owed > new.quote_held {
        return Err(Error::OwesTooMuch);
    }
    if new.base_held > base || new.quote_held > quote {
        return Err(Error::NotBacked);
    }
    if old.is_some_and(|old| new.trades < old.trades || new.at < old.at) {
        return Err(Error::GoesBack);
    }
    if new.at.max(new.last_at) > now + APART {
        return Err(Error::TooNew);
    }
    Ok(())
}

fn decode(state: &Bytes) -> Result<Option<Market>, Error> {
    if state.is_empty() {
        return Ok(None);
    }
    let bytes: BytesN<192> = state.try_into().map_err(|_| Error::BadState)?;
    let bytes = bytes.to_array();
    let time = |i: usize| u64::from_be_bytes(bytes[i * 8..][..8].try_into().unwrap());
    let amount = |i: usize| i128::from_be_bytes(bytes[32 + i * 16..][..16].try_into().unwrap());
    if (0..10).any(|i| amount(i) < 0) {
        return Err(Error::BadState);
    }
    Ok(Some(Market {
        at: time(0),
        from: time(1),
        trades: time(2),
        last_at: time(3),
        last: amount(0),
        high: amount(1),
        low: amount(2),
        volume: amount(3),
        bid: amount(4),
        ask: amount(5),
        base_held: amount(6),
        base_owed: amount(7),
        quote_held: amount(8),
        quote_owed: amount(9),
    }))
}
