//! What an amount is worth in dollars, by the price oracle in `apps/oracle` and only while a
//! second oracle agrees with it. Any oracle with the SEP-40 interface can be either.
#![no_std]

use soroban_sdk::{
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype, Address,
    Env, Symbol,
};

#[cfg(test)]
mod test;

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

/// The part of SEP-40 used here.
#[contractclient(name = "OracleClient")]
pub trait Oracle {
    fn lastprice(env: Env, asset: Asset) -> Option<PriceData>;
    fn decimals(env: Env) -> u32;
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Error {
    /// One of the oracles does not have the asset, or no price above zero for it.
    NoPrice = 1,
    TooOld = 2,
    /// The two are over 10% apart.
    Disagree = 3,
}

#[contracttype]
enum Key {
    Oracle,
    Second,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Worth {
    #[topic]
    pub asset: Asset,
    pub amount: i128,
    pub dollars: i128,
}

/// In seconds. Ours is saved every 45 or so, and its timestamp is up to 59 older than the price.
const OLDEST: u64 = 180;
/// Reflector has a new price every five minutes, and can be a round late.
const SECOND_OLDEST: u64 = 900;

#[contract]
pub struct Prices;

#[contractimpl]
impl Prices {
    /// Fixed here, as whoever could pick the oracles could pick the price.
    pub fn __constructor(env: Env, oracle: Address, second: Address) {
        env.storage().instance().set(&Key::Oracle, &oracle);
        env.storage().instance().set(&Key::Second, &second);
    }

    /// In dollars, with as many decimals as `amount` has.
    pub fn worth(env: Env, asset: Asset, amount: i128) -> Result<i128, Error> {
        let (price, dollar) = read(&env, Key::Oracle, &asset, OLDEST)?;
        let (other, other_dollar) = read(&env, Key::Second, &asset, SECOND_OLDEST)?;
        // The two may have different decimals.
        let (ours, theirs) = (price * other_dollar, other * dollar);
        if (ours - theirs).abs() > theirs / 10 {
            return Err(Error::Disagree);
        }
        let dollars = amount * price / dollar;
        Worth {
            asset,
            amount,
            dollars,
        }
        .publish(&env);
        Ok(dollars)
    }
}

/// A price at most `oldest` seconds away from now, and one dollar in its decimals.
fn read(env: &Env, oracle: Key, asset: &Asset, oldest: u64) -> Result<(i128, i128), Error> {
    let oracle: Address = env.storage().instance().get(&oracle).unwrap();
    let oracle = OracleClient::new(env, &oracle);
    let last = oracle.lastprice(asset).ok_or(Error::NoPrice)?;
    if last.price <= 0 {
        return Err(Error::NoPrice);
    }
    if last.timestamp.abs_diff(env.ledger().timestamp()) > oldest {
        return Err(Error::TooOld);
    }
    Ok((last.price, 10i128.pow(oracle.decimals())))
}
