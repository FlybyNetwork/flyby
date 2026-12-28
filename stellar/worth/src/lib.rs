//! What an amount is worth in dollars, by the price guard in `stellar/guard`: the median of several
//! oracles, or no answer at all.
#![no_std]

use soroban_sdk::{
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype, Address,
    Env, Symbol,
};

#[cfg(test)]
mod test;

/// The part of the guard used here.
#[contractclient(name = "GuardClient")]
pub trait Guard {
    fn median(env: Env, asset: Symbol) -> Result<i128, Error>;
    fn decimals(env: Env) -> u32;
}

/// The first four are the guard's.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Error {
    /// Fewer than three oracles have a price that is not stale.
    TooFew = 1,
    /// Three have one, but not three that agree.
    Apart = 2,
    /// The guard does not have the asset.
    Unknown = 3,
    /// The guard could not ask one of its oracles.
    Failed = 4,
    /// The amount times the price does not fit.
    TooLarge = 5,
}

#[contracttype]
enum Key {
    Guard,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Worth {
    #[topic]
    pub asset: Symbol,
    pub amount: i128,
    pub dollars: i128,
}

#[contract]
pub struct Prices;

#[contractimpl]
impl Prices {
    /// Fixed here, as whoever could pick the guard could pick the price.
    pub fn __constructor(env: Env, guard: Address) {
        env.storage().instance().set(&Key::Guard, &guard);
    }

    /// In dollars, with as many decimals as `amount` has.
    pub fn worth(env: Env, asset: Symbol, amount: i128) -> Result<i128, Error> {
        let guard: Address = env.storage().instance().get(&Key::Guard).unwrap();
        let guard = GuardClient::new(&env, &guard);
        let price = match guard.try_median(&asset) {
            Ok(price) => price.unwrap(),
            // It says why there is none. Don't go on with an older one instead.
            Err(why) => return Err(why.unwrap()),
        };
        let dollar = 10i128.pow(guard.decimals());
        let dollars = amount.checked_mul(price).ok_or(Error::TooLarge)? / dollar;
        Worth {
            asset,
            amount,
            dollars,
        }
        .publish(&env);
        Ok(dollars)
    }
}
