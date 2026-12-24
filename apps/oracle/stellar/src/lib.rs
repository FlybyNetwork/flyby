//! Prices any contract on Stellar can read, through the interface most oracles
//! here share (SEP-40). The record is on a session, whose timer keeps it fresh.
//! A price is the session operator's word: check its `timestamp`.
#![no_std]

use flyby_stellar::HubClient;
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, vec, Address, Bytes, BytesN, Env, Symbol,
    Vec,
};

#[cfg(test)]
mod test;

/// An asset's bytes in the record: its price, then the Unix second it is from.
const PRICE: u32 = 16;
/// The session saves at least this often, in seconds, while prices arrive.
const RESOLUTION: u32 = 60;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Error {
    /// The prices are already on a session.
    Open = 1,
    BadState = 2,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Asset {
    Stellar(Address),
    Other(Symbol),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

#[contracttype]
enum Key {
    Hub,
    Owner,
    Assets,
    Prices,
}

#[contract]
pub struct Oracle;

#[contractimpl]
impl Oracle {
    /// `assets` in the order the session's contract has their feeds.
    pub fn __constructor(env: Env, hub: Address, owner: Address, assets: Vec<Symbol>) {
        let mut prices = Bytes::new(&env);
        for _ in 0..assets.len() {
            prices.extend_from_array(&[0; PRICE as usize]);
        }
        let storage = env.storage().instance();
        storage.set(&Key::Hub, &hub);
        storage.set(&Key::Owner, &owner);
        storage.set(&Key::Assets, &assets);
        storage.set(&Key::Prices, &prices);
    }

    /// Hands the prices to a session.
    pub fn open(env: Env, operator: u32, engine_app: BytesN<32>) -> Result<u64, Error> {
        only_owner(&env);
        let app = env.current_contract_address();
        if hub(&env).record(&app, &record(&env)).is_some() {
            return Err(Error::Open);
        }
        Ok(hub(&env).delegate(
            &app,
            &record(&env),
            &stored(&env),
            &operator,
            &engine_app,
            &Bytes::new(&env),
        ))
    }

    /// Asks the session to bring the prices home.
    pub fn close(env: Env) -> u32 {
        only_owner(&env);
        hub(&env).request_undelegation(&env.current_contract_address(), &record(&env))
    }

    /// Takes the prices back from a session that did not answer `close`.
    pub fn rollback(env: Env) {
        only_owner(&env);
        let state = hub(&env).rollback(&env.current_contract_address(), &record(&env));
        env.storage().instance().set(&Key::Prices, &state);
    }

    pub fn base(env: Env) -> Asset {
        Asset::Other(Symbol::new(&env, "USD"))
    }

    pub fn assets(env: Env) -> Vec<Asset> {
        let mut all = Vec::new(&env);
        for name in names(&env) {
            all.push_back(Asset::Other(name));
        }
        all
    }

    pub fn decimals(_env: Env) -> u32 {
        8
    }

    pub fn resolution(_env: Env) -> u32 {
        RESOLUTION
    }

    pub fn lastprice(env: Env, asset: Asset) -> Option<PriceData> {
        let Asset::Other(name) = asset else {
            return None;
        };
        let at = names(&env).first_index_of(&name)? * PRICE;
        let on_session = hub(&env).record(&env.current_contract_address(), &record(&env));
        let state = on_session.map_or_else(|| stored(&env), |r| r.state);
        let price = number(&state, at)?;
        let timestamp = number(&state, at + PRICE / 2)?;
        (price > 0).then_some(PriceData {
            price: price.into(),
            timestamp,
        })
    }

    /// Only the last price is kept, so there is none for a time before it, long after it, or yet to come.
    pub fn price(env: Env, asset: Asset, timestamp: u64) -> Option<PriceData> {
        let come = timestamp <= env.ledger().timestamp();
        Self::lastprice(env, asset).filter(|last| {
            let end = last.timestamp.saturating_add(RESOLUTION as u64);
            come && (last.timestamp..end).contains(&timestamp)
        })
    }

    /// Only the last price is kept, however many `records` are asked for.
    pub fn prices(env: Env, asset: Asset, records: u32) -> Option<Vec<PriceData>> {
        let last = Self::lastprice(env.clone(), asset)?;
        (records > 0).then(|| vec![&env, last])
    }

    pub fn flyby_undelegate(env: Env, key: Bytes, state: Bytes) -> Result<(), Error> {
        hub(&env).address.require_auth();
        if key != record(&env) || state.len() != stored(&env).len() {
            return Err(Error::BadState);
        }
        env.storage().instance().set(&Key::Prices, &state);
        Ok(())
    }
}

fn record(env: &Env) -> Bytes {
    Bytes::from_slice(env, b"prices")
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

fn names(env: &Env) -> Vec<Symbol> {
    env.storage().instance().get(&Key::Assets).unwrap()
}

fn stored(env: &Env) -> Bytes {
    env.storage().instance().get(&Key::Prices).unwrap()
}

fn number(state: &Bytes, at: u32) -> Option<u64> {
    if state.len() < at + 8 {
        return None;
    }
    let mut bytes = [0; 8];
    state.slice(at..at + 8).copy_into_slice(&mut bytes);
    Some(u64::from_be_bytes(bytes))
}
