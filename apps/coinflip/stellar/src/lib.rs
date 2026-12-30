//! Coin flip on Stellar: lends its coin to a session, where it is flipped, and keeps the count.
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
    /// There are no more coins than before, or fewer heads or tails, or less was put on them.
    GoesBack = 2,
}

/// All coins that landed on sessions.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Count {
    pub flips: u64,
    pub heads: u64,
    /// All that was put on them, by both sides.
    pub staked: i128,
    /// One hash over all of them. Whoever has the session's events can work it out again, as the page does.
    pub hash: BytesN<32>,
}

#[contracttype]
enum Key {
    Hub,
    Owner,
    Last,
}

#[contract]
pub struct Coinflip;

#[contractimpl]
impl Coinflip {
    pub fn __constructor(env: Env, hub: Address, owner: Address) {
        env.storage().instance().set(&Key::Hub, &hub);
        env.storage().instance().set(&Key::Owner, &owner);
    }

    /// Hands the coin to a session. The hub refuses one that is away already.
    pub fn open(env: Env, operator: u32, engine_app: BytesN<32>) -> u64 {
        only_owner(&env);
        hub(&env).delegate_checked(
            &env.current_contract_address(),
            &coin(&env),
            &stored(&env),
            &operator,
            &engine_app,
            &Bytes::new(&env),
        )
    }

    /// Asks the session to bring the coin home.
    pub fn close(env: Env) -> u32 {
        only_owner(&env);
        hub(&env).request_undelegation(&env.current_contract_address(), &coin(&env))
    }

    /// Takes the coin back from a session that did not answer `close`.
    pub fn rollback(env: Env) {
        only_owner(&env);
        let state = hub(&env).rollback(&env.current_contract_address(), &coin(&env));
        // It is empty if no coin has landed yet.
        if let Ok(Some(_)) = decode(&state) {
            env.storage().instance().set(&Key::Last, &state);
        }
    }

    /// How many landed so far, once one has.
    pub fn count(env: Env) -> Result<Option<Count>, Error> {
        let record = hub(&env).record(&env.current_contract_address(), &coin(&env));
        decode(&record.map_or_else(|| stored(&env), |r| r.state))
    }

    /// The rule that Stellar holds a session to: each change brings more coins, and takes away neither heads nor tails nor stakes.
    pub fn flyby_check(_env: Env, _key: Bytes, old: Bytes, new: Bytes) -> Result<(), Error> {
        let new = decode(&new)?.ok_or(Error::BadState)?;
        let Some(old) = decode(&old)? else {
            return Ok(());
        };
        let tails = |count: &Count| count.flips - count.heads;
        if new.flips <= old.flips
            || new.heads < old.heads
            || tails(&new) < tails(&old)
            || new.staked < old.staked
        {
            return Err(Error::GoesBack);
        }
        Ok(())
    }

    pub fn flyby_undelegate(env: Env, key: Bytes, state: Bytes) -> Result<(), Error> {
        only_hub(&env);
        if key != coin(&env) {
            return Err(Error::BadState);
        }
        // One that comes back empty says nothing of the coins so far.
        if decode(&state)?.is_some() {
            env.storage().instance().set(&Key::Last, &state);
        }
        Ok(())
    }
}

fn coin(env: &Env) -> Bytes {
    Bytes::from_slice(env, b"coin")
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

fn stored(env: &Env) -> Bytes {
    let last = env.storage().instance().get(&Key::Last);
    last.unwrap_or_else(|| Bytes::new(env))
}

fn decode(state: &Bytes) -> Result<Option<Count>, Error> {
    if state.is_empty() {
        return Ok(None);
    }
    let bytes: BytesN<64> = state.try_into().map_err(|_| Error::BadState)?;
    let bytes = bytes.to_array();
    let count = Count {
        flips: u64::from_be_bytes(bytes[..8].try_into().unwrap()),
        heads: u64::from_be_bytes(bytes[8..16].try_into().unwrap()),
        staked: i128::from_be_bytes(bytes[16..32].try_into().unwrap()),
        hash: BytesN::from_array(state.env(), bytes[32..].try_into().unwrap()),
    };
    if count.heads > count.flips || count.staked < 0 {
        return Err(Error::BadState);
    }
    Ok(Some(count))
}
