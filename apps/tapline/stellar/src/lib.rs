//! Tapline on Stellar: keeps what a market's taps staked and got back in all,
//! and a hash of the prices that decided them. The market itself is on a
//! session, and its contract there sends them. What breaks a rule in `check` is
//! refused, and the last good totals stay.
#![no_std]

use flyby_stellar::HubClient;
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token::TokenClient,
    Address, Bytes, BytesN, Env,
};

#[cfg(test)]
mod test;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Error {
    BadState = 1,
    NotAllowed = 2,
    /// Open taps could win more than the market holds.
    OwesTooMuch = 3,
    /// The market says that it holds more dollars than the hub has for all sessions.
    NotBacked = 4,
    /// A total fell, or the prices end before those that are here. The same ones may come again.
    GoesBack = 5,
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
    /// What all open taps would get if every one of them won.
    pub owed: i128,
    /// When the market was made, in Unix seconds.
    pub since: u64,
    /// The seconds whose prices are in the hash: from this one,
    pub from: u64,
    /// up to and without this one.
    pub until: u64,
    /// The SHA-256 of each second's lowest and highest price, eight bytes each, and zeros for a second without one.
    pub prices: BytesN<32>,
}

/// Totals that kept every rule. It leads whoever checks a bet to the transaction that has its prices.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Accepted {
    pub from: u64,
    pub until: u64,
    pub prices: BytesN<32>,
}

#[contracttype]
enum Key {
    Hub,
    Owner,
    Dollar,
    Totals,
}

#[contract]
pub struct Tapline;

#[contractimpl]
impl Tapline {
    /// `dollar` is the token that the market is played in.
    pub fn __constructor(env: Env, hub: Address, owner: Address, dollar: Address) {
        env.storage().instance().set(&Key::Hub, &hub);
        env.storage().instance().set(&Key::Owner, &owner);
        env.storage().instance().set(&Key::Dollar, &dollar);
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

    /// Takes the record back from a session that did not answer `close`. If it breaks a rule, the totals from before stay.
    pub fn rollback(env: Env) {
        only_owner(&env);
        let hub = hub(&env);
        let state = hub.rollback(&env.current_contract_address(), &record(&env));
        let _ = accept(&env, &hub.address, &state);
    }

    /// The last that kept every rule. Nothing before the first time. Sent as a transaction, this keeps the contract
    /// for 30 more days.
    pub fn totals(env: Env) -> Option<Totals> {
        renew(&env);
        decode(&stored(&env)).ok()
    }

    /// The market's totals, right after they were committed. An error here is a refusal: the hub's `ActionRan` event
    /// says so, and `totals` stays as it was.
    pub fn flyby_action(env: Env, app: Address, data: Bytes) -> Result<(), Error> {
        let hub = hub(&env).address;
        hub.require_auth();
        if app != env.current_contract_address() {
            return Err(Error::NotAllowed);
        }
        accept(&env, &hub, &data)
    }

    /// The record comes home whatever it says. If it breaks a rule, the totals from before stay.
    pub fn flyby_undelegate(env: Env, key: Bytes, state: Bytes) -> Result<(), Error> {
        let hub = hub(&env).address;
        hub.require_auth();
        if key != record(&env) {
            return Err(Error::BadState);
        }
        let _ = accept(&env, &hub, &state);
        Ok(())
    }
}

fn record(env: &Env) -> Bytes {
    Bytes::from_slice(env, b"totals")
}

/// Stellar archives a contract nobody renews: this gives it 30 more days.
fn renew(env: &Env) {
    env.storage().instance().extend_ttl(518_400 / 2, 518_400);
}

fn hub(env: &Env) -> HubClient<'_> {
    renew(env);
    let address: Address = env.storage().instance().get(&Key::Hub).unwrap();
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

fn accept(env: &Env, hub: &Address, state: &Bytes) -> Result<(), Error> {
    let new = decode(state)?;
    let dollar: Address = env.storage().instance().get(&Key::Dollar).unwrap();
    let backing = TokenClient::new(env, &dollar).balance(hub);
    check(&new, decode(&stored(env)).ok().as_ref(), backing)?;
    env.storage().instance().set(&Key::Totals, state);
    Accepted {
        from: new.from,
        until: new.until,
        prices: new.prices,
    }
    .publish(env);
    Ok(())
}

/// `backing` is what the hub really has of the dollar, for every session. What it has for this one alone only the hub
/// knows, and Stellar lets no contract call one that is calling it.
fn check(new: &Totals, last: Option<&Totals>, backing: i128) -> Result<(), Error> {
    if new.taps < 0 || new.staked < 0 || new.paid < 0 || new.owed < 0 || new.from > new.until {
        return Err(Error::BadState);
    }
    if new.owed > new.held {
        return Err(Error::OwesTooMuch);
    }
    if new.held > backing {
        return Err(Error::NotBacked);
    }
    let goes_back = last.is_some_and(|last| {
        new.since != last.since
            || new.taps < last.taps
            || new.staked < last.staked
            || new.paid < last.paid
            || new.until < last.until
    });
    if goes_back {
        return Err(Error::GoesBack);
    }
    Ok(())
}

fn decode(state: &Bytes) -> Result<Totals, Error> {
    let bytes: BytesN<136> = state.try_into().map_err(|_| Error::BadState)?;
    let bytes = bytes.to_array();
    let amount = |i: usize| i128::from_be_bytes(bytes[i * 16..][..16].try_into().unwrap());
    let second = |i: usize| u64::from_be_bytes(bytes[80 + i * 8..][..8].try_into().unwrap());
    let prices: [u8; 32] = bytes[104..].try_into().unwrap();
    Ok(Totals {
        taps: amount(0),
        staked: amount(1),
        paid: amount(2),
        held: amount(3),
        owed: amount(4),
        since: second(0),
        from: second(1),
        until: second(2),
        prices: BytesN::from_array(state.env(), &prices),
    })
}
