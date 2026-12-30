//! Tapline on Stellar: keeps what a market's taps staked and got back in all,
//! and a hash of the prices that decided them. The market itself is on a
//! session, and its contract there sends them. The hub takes nothing that breaks
//! a rule in `check`. Totals with a price far from a price guard's, or with more
//! than the hub has, are left aside here, and the last good ones stay.
#![no_std]

use flyby_stellar::{guard_price, is_near, HubClient};
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token::TokenClient,
    Address, Bytes, BytesN, Env, Symbol,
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
    /// The lowest or the highest price is too far from the guard's.
    TooFar = 6,
    /// The prices end at a time that has not come yet.
    TooNew = 7,
}

/// How far the clocks here and on the session can be apart, in seconds. A ledger's time may be a minute ahead.
const APART: u64 = 120;

/// Prices have to be within a tenth of the guard's. XLM can move by more than 5% before all oracles have it: `evidence/guard-bound.txt`.
const PART: i128 = 10;
/// In seconds. The guard knows only the price now, so prices that end longer ago aren't compared with it.
const RECENT: u64 = 300;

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
    /// The lowest and the highest of them, with 8 decimals. Zeros if there was none.
    pub low: u64,
    pub high: u64,
    /// When such prices were last near the guard's, in Unix seconds, and zero before that.
    pub compared: u64,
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
    Asset,
    Guard,
    Totals,
    Compared,
}

#[contract]
pub struct Tapline;

#[contractimpl]
impl Tapline {
    /// `dollar` is the token that the market is played in, and `asset` what the guard calls the one whose price it is about.
    /// `guard` is fixed here, as whoever could change it could choose the price. None where there are no other oracles, as
    /// on a local network: then no prices are compared.
    pub fn __constructor(
        env: Env,
        hub: Address,
        owner: Address,
        dollar: Address,
        asset: Symbol,
        guard: Option<Address>,
    ) {
        env.storage().instance().set(&Key::Hub, &hub);
        env.storage().instance().set(&Key::Owner, &owner);
        env.storage().instance().set(&Key::Dollar, &dollar);
        env.storage().instance().set(&Key::Asset, &asset);
        env.storage().instance().set(&Key::Guard, &guard);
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

    /// Takes the record back from a session that did not answer `close`. If the hub has less or a price is too far off, the totals from before stay.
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
        last(&env)
    }

    /// The rules that Stellar holds a session to, as an honest one never breaks them. The price is not among them, as the market
    /// moves and the other oracles may fail, nor what the hub has, as somebody who took theirs out can be paid before the
    /// totals get here. Either could keep the record from coming home.
    pub fn flyby_check(env: Env, _key: Bytes, old: Bytes, new: Bytes) -> Result<(), Error> {
        check(&env, &decode(&new, 0)?, decode(&old, 0).ok().as_ref())
    }

    /// The market's totals, right after they were committed. An error here is a refusal: the hub's `ActionRan` event
    /// says so, and `totals` stays as it was.
    pub fn flyby_action(env: Env, app: Address, data: Bytes) -> Result<(), Error> {
        let hub = only_hub(&env);
        if app != env.current_contract_address() {
            return Err(Error::NotAllowed);
        }
        accept(&env, &hub, &data)
    }

    /// The hub asked `flyby_check` before. If the hub has less or a price is too far off, the record comes home and the totals from before stay.
    pub fn flyby_undelegate(env: Env, key: Bytes, state: Bytes) -> Result<(), Error> {
        let hub = only_hub(&env);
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

/// For what the hub calls. It keeps this contract no longer, as that would cost more than an operator pays for a commit.
fn only_hub(env: &Env) -> Address {
    let hub: Address = env.storage().instance().get(&Key::Hub).unwrap();
    hub.require_auth();
    hub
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

fn last(env: &Env) -> Option<Totals> {
    let compared = env.storage().instance().get(&Key::Compared);
    decode(&stored(env), compared.unwrap_or(0)).ok()
}

fn accept(env: &Env, hub: &Address, state: &Bytes) -> Result<(), Error> {
    let new = decode(state, 0)?;
    check(env, &new, last(env).as_ref())?;
    let dollar: Address = env.storage().instance().get(&Key::Dollar).unwrap();
    // What the hub has for every session. What it has for this one alone only the hub knows, and Stellar lets no
    // contract call one that is calling it.
    if new.held > TokenClient::new(env, &dollar).balance(hub) {
        return Err(Error::NotBacked);
    }
    if let Some(price) = price_for(env, &new) {
        if ![new.low, new.high]
            .iter()
            .all(|one| is_near(*one, price, PART))
        {
            return Err(Error::TooFar);
        }
        let now = env.ledger().timestamp();
        env.storage().instance().set(&Key::Compared, &now);
    }
    env.storage().instance().set(&Key::Totals, state);
    Accepted {
        from: new.from,
        until: new.until,
        prices: new.prices,
    }
    .publish(env);
    Ok(())
}

/// The guard's price, if there are new prices to compare with it.
fn price_for(env: &Env, new: &Totals) -> Option<i128> {
    if new.high == 0 || new.until + RECENT < env.ledger().timestamp() {
        return None;
    }
    let guard: Option<Address> = env.storage().instance().get(&Key::Guard).unwrap();
    let asset = env.storage().instance().get(&Key::Asset).unwrap();
    guard_price(env, &guard?, &asset)
}

fn check(env: &Env, new: &Totals, last: Option<&Totals>) -> Result<(), Error> {
    let is_below = [new.taps, new.staked, new.paid, new.owed]
        .iter()
        .any(|n| *n < 0);
    // Without a price both are zero, and nothing with one can pass for that.
    let has_low = (new.low == 0) == (new.high == 0) && new.low <= new.high;
    if is_below || !has_low || new.from > new.until {
        return Err(Error::BadState);
    }
    if new.owed > new.held {
        return Err(Error::OwesTooMuch);
    }
    if new.until > env.ledger().timestamp() + APART {
        return Err(Error::TooNew);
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

fn decode(state: &Bytes, compared: u64) -> Result<Totals, Error> {
    let bytes: BytesN<152> = state.try_into().map_err(|_| Error::BadState)?;
    let bytes = bytes.to_array();
    let amount = |i: usize| i128::from_be_bytes(bytes[i * 16..][..16].try_into().unwrap());
    let second = |i: usize| u64::from_be_bytes(bytes[80 + i * 8..][..8].try_into().unwrap());
    let prices: [u8; 32] = bytes[104..136].try_into().unwrap();
    let price = |i: usize| u64::from_be_bytes(bytes[136 + i * 8..][..8].try_into().unwrap());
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
        low: price(0),
        high: price(1),
        compared,
    })
}
