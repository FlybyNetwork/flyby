//! Tapline on Stellar: keeps what a market's taps staked and got back in all.
//! The market itself is on a session, and its contract there writes the totals.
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

/// Of every tap settled since the market was made. Amounts are in the smallest unit of its token.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Totals {
    pub taps: i128,
    pub staked: i128,
    /// Payouts of wins, and stakes given back.
    pub paid: i128,
    /// The tokens in the market's contract: the pool, and the stakes of open taps.
    pub held: i128,
    /// When the market was made, in Unix seconds.
    pub since: u64,
}

#[contracttype]
enum Key {
    Hub,
    Owner,
    Totals,
}

#[contract]
pub struct Tapline;

#[contractimpl]
impl Tapline {
    pub fn __constructor(env: Env, hub: Address, owner: Address) {
        env.storage().instance().set(&Key::Hub, &hub);
        env.storage().instance().set(&Key::Owner, &owner);
    }

    /// Hands the record to a market on a session. The hub refuses one that is away already.
    pub fn open(env: Env, operator: u32, engine_app: BytesN<32>) -> u64 {
        only_owner(&env);
        hub(&env).delegate(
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
        env.storage().instance().set(&Key::Totals, &state);
    }

    /// As the market last wrote them. Nothing before the first time. While its record is lent to a session, they are
    /// in the hub's copy of that.
    pub fn totals(env: Env) -> Result<Option<Totals>, Error> {
        let away = hub(&env).record(&env.current_contract_address(), &record(&env));
        decode(&away.map_or_else(|| stored(&env), |r| r.state))
    }

    pub fn flyby_undelegate(env: Env, key: Bytes, state: Bytes) -> Result<(), Error> {
        hub(&env).address.require_auth();
        if key != record(&env) {
            return Err(Error::BadState);
        }
        decode(&state)?;
        env.storage().instance().set(&Key::Totals, &state);
        Ok(())
    }
}

fn record(env: &Env) -> Bytes {
    Bytes::from_slice(env, b"totals")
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
    let totals = env.storage().instance().get(&Key::Totals);
    totals.unwrap_or_else(|| Bytes::new(env))
}

fn decode(state: &Bytes) -> Result<Option<Totals>, Error> {
    if state.is_empty() {
        return Ok(None);
    }
    let bytes: BytesN<72> = state.try_into().map_err(|_| Error::BadState)?;
    let bytes = bytes.to_array();
    let number = |i: usize| i128::from_be_bytes(bytes[i * 16..][..16].try_into().unwrap());
    Ok(Some(Totals {
        taps: number(0),
        staked: number(1),
        paid: number(2),
        held: number(3),
        since: u64::from_be_bytes(bytes[64..].try_into().unwrap()),
    }))
}
