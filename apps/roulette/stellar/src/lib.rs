//! Roulette on Stellar: lends its table to a session, where the rounds run, and
//! keeps the latest numbers.
#![no_std]

use flyby_stellar::HubClient;
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, Address, Bytes, BytesN, Env, Vec,
};

#[cfg(test)]
mod test;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Error {
    BadState = 1,
    /// There are fewer spins than before, or a newer round without one more, or the last round is an older one or not as it was.
    GoesBack = 2,
}

/// How many numbers the table remembers.
const KEPT: usize = 20;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Table {
    /// Spins that someone had bet on and whose ball landed while the table was on a session, since it was made.
    pub spins: u64,
    /// The last of them: its round, what was bet on it, and what it paid.
    pub round: u64,
    pub staked: i128,
    pub paid: i128,
    /// The latest numbers, newest first.
    pub numbers: Vec<u32>,
    /// The SHA-256 of the request and the answer behind the newest round, as `digest` in the session's contract makes it.
    pub digest: BytesN<32>,
    /// What the bank had after the last ball, as the session says. Of a table that came home, when it left the session.
    pub bank: i128,
    /// What players had won until then and not collected yet.
    pub owed: i128,
}

const SIZE: usize = 48 + KEPT + 32 + 32;

#[contracttype]
enum Key {
    Hub,
    Owner,
    Last,
}

#[contract]
pub struct Roulette;

#[contractimpl]
impl Roulette {
    pub fn __constructor(env: Env, hub: Address, owner: Address) {
        env.storage().instance().set(&Key::Hub, &hub);
        env.storage().instance().set(&Key::Owner, &owner);
    }

    /// Hands the table to a session. The hub refuses one that is away already.
    pub fn open(env: Env, operator: u32, engine_app: BytesN<32>) -> u64 {
        only_owner(&env);
        hub(&env).delegate_checked(
            &env.current_contract_address(),
            &table(&env),
            &stored(&env),
            &operator,
            &engine_app,
            &Bytes::new(&env),
        )
    }

    /// Asks the session to bring the table home.
    pub fn close(env: Env) -> u32 {
        only_owner(&env);
        hub(&env).request_undelegation(&env.current_contract_address(), &table(&env))
    }

    /// Takes the table back from a session that did not answer `close`.
    pub fn rollback(env: Env) {
        only_owner(&env);
        let state = hub(&env).rollback(&env.current_contract_address(), &table(&env));
        // It is empty if no ball has landed yet.
        if let Ok(Some(_)) = decode(&state) {
            env.storage().instance().set(&Key::Last, &state);
        }
    }

    /// The latest numbers, once a ball has landed.
    pub fn last(env: Env) -> Result<Option<Table>, Error> {
        let record = hub(&env).record(&env.current_contract_address(), &table(&env));
        decode(&record.map_or_else(|| stored(&env), |r| r.state))
    }

    /// The rule that Stellar holds a session to: spins are never fewer, and the last round stays as it was until a newer one, which takes one more spin.
    pub fn flyby_check(_env: Env, _key: Bytes, old: Bytes, new: Bytes) -> Result<(), Error> {
        let new = decode(&new)?.ok_or(Error::BadState)?;
        let Some(old) = decode(&old)? else {
            return Ok(());
        };
        // A ball of an earlier round can land later, and wins are collected.
        let same = Table {
            spins: new.spins,
            bank: new.bank,
            owed: new.owed,
            ..old.clone()
        };
        let is_newer = new.round > old.round && new.spins > old.spins;
        if !is_newer && (new != same || new.spins < old.spins) {
            return Err(Error::GoesBack);
        }
        Ok(())
    }

    pub fn flyby_undelegate(env: Env, key: Bytes, state: Bytes) -> Result<(), Error> {
        only_hub(&env);
        if key != table(&env) {
            return Err(Error::BadState);
        }
        // One that comes back empty says nothing of the numbers so far.
        if decode(&state)?.is_some() {
            env.storage().instance().set(&Key::Last, &state);
        }
        Ok(())
    }
}

fn table(env: &Env) -> Bytes {
    Bytes::from_slice(env, b"table")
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

fn decode(state: &Bytes) -> Result<Option<Table>, Error> {
    if state.is_empty() {
        return Ok(None);
    }
    let bytes: BytesN<SIZE> = state.try_into().map_err(|_| Error::BadState)?;
    let bytes = bytes.to_array();
    let whole = |at: usize| u64::from_be_bytes(bytes[at..at + 8].try_into().unwrap());
    let amount = |at: usize| i128::from_be_bytes(bytes[at..at + 16].try_into().unwrap());
    let digest: [u8; 32] = bytes[48 + KEPT..80 + KEPT].try_into().unwrap();
    let mut numbers = Vec::new(state.env());
    // 255 stands for a spin that has not been.
    for number in bytes[48..48 + KEPT]
        .iter()
        .take_while(|number| **number != 255)
    {
        if *number > 36 {
            return Err(Error::BadState);
        }
        numbers.push_back(*number as u32);
    }
    Ok(Some(Table {
        spins: whole(0),
        round: whole(8),
        staked: amount(16),
        paid: amount(32),
        numbers,
        digest: BytesN::from_array(state.env(), &digest),
        bank: amount(80 + KEPT),
        owed: amount(96 + KEPT),
    }))
}
