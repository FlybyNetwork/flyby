//! Prices any contract on Stellar can read, through the interface most oracles
//! here share (SEP-40). The record is on a session, whose timer keeps it fresh.
//! A price is the session operator's word: check its `timestamp`.
#![no_std]

use flyby_stellar::HubClient;
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, Address, Bytes, BytesN,
    ContractExecutable, Env, Symbol, Vec,
};

#[cfg(test)]
mod test;

/// The bytes of a number in the record.
const NUMBER: u32 = 8;
/// The minutes that `price` and `prices` go back, with the present one.
const MINUTES: u32 = 10;
/// The earlier minutes kept for each asset: with the last price's own, one more than are told, as
/// the ledger may not be in that one yet.
const PAST: u32 = MINUTES;
/// An asset's numbers in the record: price, its Unix second, the low and high since an earlier
/// second, that second, and the last price saved in each earlier minute with its second, newest first.
/// A build with another count cannot use what this one stored: it needs a new contract, not `upgrade`.
const NUMBERS: u32 = 5 + 2 * PAST;
/// In seconds. The session saves more often than this while prices arrive.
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

/// What the session saved last.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Save {
    pub price: i128,
    /// The exact Unix second of the price. It can be a few seconds ahead of the ledger's time.
    pub second: u64,
    /// The lowest and highest price posted from the second `since` up to this one: 100 seconds, or
    /// fewer after a silence. They leave out what came after an earlier save and before `since`.
    pub low: i128,
    pub high: i128,
    pub since: u64,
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
        for _ in 0..assets.len() * NUMBERS {
            prices.extend_from_array(&[0; NUMBER as usize]);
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
        // No session takes a record of another size, so one would end this contract.
        if state.len() == stored(&env).len() {
            env.storage().instance().set(&Key::Prices, &state);
        }
    }

    /// Replaces this contract's code. The address and the prices stay.
    pub fn upgrade(env: Env, wasm_hash: BytesN<32>) {
        only_owner(&env);
        let code = ContractExecutable::Wasm(wasm_hash);
        env.deployer().update_current_contract(code);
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

    /// However old it is. The timestamp is the start of the price's minute.
    pub fn lastprice(env: Env, asset: Asset) -> Option<PriceData> {
        minutes(&env, asset, 1, 0)?.first()
    }

    /// The last price saved in the minute that `timestamp` is in, one of the latest ten. None if
    /// nothing was saved in it, or if it is yet to come.
    pub fn price(env: Env, asset: Asset, timestamp: u64) -> Option<PriceData> {
        if timestamp > env.ledger().timestamp() {
            return None;
        }
        let kept = Self::prices(env, asset, MINUTES)?;
        kept.iter().find(|p| p.timestamp == minute(timestamp))
    }

    /// The last price saved in each of the latest ten minutes, newest first, and `records` of them
    /// at most. A minute in which nothing was saved is left out.
    pub fn prices(env: Env, asset: Asset, records: u32) -> Option<Vec<PriceData>> {
        let now = minute(env.ledger().timestamp());
        let oldest = now.saturating_sub(u64::from((MINUTES - 1) * RESOLUTION));
        minutes(&env, asset, records, oldest)
    }

    /// The last price with its exact second, and how low and high it went before it.
    pub fn last_save(env: Env, asset: Asset) -> Option<Save> {
        let (state, start) = find(&env, asset)?;
        let get = |i| number(&state, start + i);
        let price = get(0)?;
        (price > 0).then_some(Save {
            price: price.into(),
            second: get(1)?,
            low: get(2)?.into(),
            high: get(3)?.into(),
            since: get(4)?,
        })
    }

    pub fn flyby_undelegate(env: Env, key: Bytes, state: Bytes) -> Result<(), Error> {
        only_hub(&env);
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

/// The newest record, and which of its numbers is the asset's first.
fn find(env: &Env, asset: Asset) -> Option<(Bytes, u32)> {
    let Asset::Other(name) = asset else {
        return None;
    };
    let start = names(env).first_index_of(&name)? * NUMBERS;
    let on_session = hub(env).record(&env.current_contract_address(), &record(env));
    Some((on_session.map_or_else(|| stored(env), |r| r.state), start))
}

/// What was saved last in each minute from `oldest` on, newest first, and `most` of them at most.
fn minutes(env: &Env, asset: Asset, most: u32, oldest: u64) -> Option<Vec<PriceData>> {
    let (state, start) = find(env, asset)?;
    let mut found = Vec::new(env);
    for i in 0..=PAST {
        if found.len() >= most {
            break;
        }
        let at = if i == 0 { start } else { start + 3 + 2 * i };
        let price = number(&state, at)?;
        let timestamp = minute(number(&state, at + 1)?);
        // The session's clock can be ahead by seconds. A minute counts once the ledger is in it.
        let is_kept = timestamp >= oldest && timestamp <= env.ledger().timestamp();
        if price > 0 && is_kept {
            found.push_back(PriceData {
                price: price.into(),
                timestamp,
            });
        }
    }
    (!found.is_empty()).then_some(found)
}

fn minute(second: u64) -> u64 {
    second - second % u64::from(RESOLUTION)
}

fn number(state: &Bytes, index: u32) -> Option<u64> {
    let at = index * NUMBER;
    if state.len() < at + NUMBER {
        return None;
    }
    let mut bytes = [0; NUMBER as usize];
    state.slice(at..at + NUMBER).copy_into_slice(&mut bytes);
    Some(u64::from_be_bytes(bytes))
}
