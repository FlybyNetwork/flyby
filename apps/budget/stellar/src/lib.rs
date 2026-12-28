//! Budget on Stellar: where an owner signs what a program may spend, and for
//! how long. The program spends on a session, which pays back the rest here.
#![no_std]

use flyby_stellar::HubClient;
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, xdr::ToXdr, Address, Bytes, BytesN, Env,
};

#[cfg(test)]
mod test;

/// The longest a budget can run, in seconds. With the ten minutes that it waits for its first money that is
/// 3 days: its money is in the session, which an operator replaces now and then.
const LONGEST: u64 = 258_600;
/// As in the contract on the session.
const MOST: i128 = 1 << 50;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Error {
    BadState = 1,
    /// The contract's owner has not chosen a session yet.
    NoSession = 2,
    NoBudget = 3,
    BadLimit = 4,
    BadTime = 5,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Budget {
    pub owner: Address,
    /// The program's key on the session.
    pub agent: BytesN<32>,
    /// The most it can spend at once. That much comes back over a minute.
    pub per_minute: i128,
    /// The seconds it runs, once money is put in on the session.
    pub time: u64,
    /// Who puts the first money in on the session, which starts the time.
    pub from: BytesN<32>,
    /// Whose session it went to. Another one uses the same numbers for its own.
    pub operator: u32,
    /// The budget's number on that session.
    pub session: u64,
    pub over: bool,
    /// None while it runs, and if the session never said.
    pub spent: Option<i128>,
}

#[contracttype]
enum Key {
    Hub,
    Owner,
    /// The operator and the contract on its session that holds the money.
    Session,
    Budgets,
    Budget(u64),
}

#[contract]
pub struct Budgets;

#[contractimpl]
impl Budgets {
    pub fn __constructor(env: Env, hub: Address, owner: Address) {
        env.storage().instance().set(&Key::Hub, &hub);
        env.storage().instance().set(&Key::Owner, &owner);
    }

    /// Chooses where budgets go. Whoever runs the session decides what becomes of
    /// them there, so this is not up to the user.
    pub fn set_session(env: Env, operator: u32, engine_app: BytesN<32>) {
        let owner: Address = env.storage().instance().get(&Key::Owner).unwrap();
        owner.require_auth();
        env.storage()
            .instance()
            .set(&Key::Session, &(operator, engine_app));
    }

    /// Lets `agent` spend on the session for `time` seconds, and returns the budget's
    /// number. The money is added there.
    pub fn open(
        env: Env,
        owner: Address,
        agent: BytesN<32>,
        per_minute: i128,
        time: u64,
        from: BytesN<32>,
    ) -> Result<u64, Error> {
        owner.require_auth();
        if per_minute <= 0 || per_minute > MOST {
            return Err(Error::BadLimit);
        }
        if time == 0 || time > LONGEST {
            return Err(Error::BadTime);
        }
        let session = env.storage().instance().get(&Key::Session);
        let (operator, engine_app): (u32, BytesN<32>) = session.ok_or(Error::NoSession)?;
        let id = Self::budgets(env.clone());
        env.storage().instance().set(&Key::Budgets, &(id + 1));
        let mut data = Bytes::from(from.clone());
        data.append(&Bytes::from(agent.clone()));
        data.extend_from_array(&per_minute.to_be_bytes());
        data.extend_from_array(&time.to_be_bytes());
        data.append(&owner.clone().to_xdr(&env));
        let session = hub(&env).delegate(
            &env.current_contract_address(),
            &key(&env, id),
            &Bytes::new(&env),
            &operator,
            &engine_app,
            &data,
        );
        let budget = Budget {
            owner,
            agent,
            per_minute,
            time,
            from,
            operator,
            session,
            over: false,
            spent: None,
        };
        env.storage().persistent().set(&Key::Budget(id), &budget);
        Ok(id)
    }

    /// Ends a budget early. The rest of the money comes back as if its time were up.
    pub fn end(env: Env, id: u64) -> Result<u32, Error> {
        Self::budget(env.clone(), id)?.owner.require_auth();
        Ok(hub(&env).request_undelegation(&env.current_contract_address(), &key(&env, id)))
    }

    /// Ends a budget whose session did not answer `end`. This brings back no money.
    pub fn rollback(env: Env, id: u64) -> Result<(), Error> {
        Self::budget(env.clone(), id)?.owner.require_auth();
        let state = hub(&env).rollback(&env.current_contract_address(), &key(&env, id));
        close(&env, id, &state)
    }

    /// How many budgets there have been. The next one gets this number.
    pub fn budgets(env: Env) -> u64 {
        env.storage().instance().get(&Key::Budgets).unwrap_or(0)
    }

    pub fn budget(env: Env, id: u64) -> Result<Budget, Error> {
        let budget = env.storage().persistent().get(&Key::Budget(id));
        budget.ok_or(Error::NoBudget)
    }

    pub fn flyby_undelegate(env: Env, key: Bytes, state: Bytes) -> Result<(), Error> {
        hub(&env).address.require_auth();
        let id: BytesN<8> = key.try_into().map_err(|_| Error::BadState)?;
        close(&env, u64::from_be_bytes(id.to_array()), &state)
    }
}

fn hub(env: &Env) -> HubClient<'_> {
    let storage = env.storage().instance();
    // Stellar archives a contract nobody renews: this gives it 30 more days.
    storage.extend_ttl(518_400 / 2, 518_400);
    let address: Address = storage.get(&Key::Hub).unwrap();
    HubClient::new(env, &address)
}

fn key(env: &Env, id: u64) -> Bytes {
    Bytes::from_array(env, &id.to_be_bytes())
}

/// `state` is what was spent, or nothing if the budget comes back as it went.
fn close(env: &Env, id: u64, state: &Bytes) -> Result<(), Error> {
    let mut budget = Budgets::budget(env.clone(), id)?;
    budget.over = true;
    if !state.is_empty() {
        let spent: BytesN<16> = state.clone().try_into().map_err(|_| Error::BadState)?;
        budget.spent = Some(i128::from_be_bytes(spent.to_array()));
    }
    env.storage().persistent().set(&Key::Budget(id), &budget);
    Ok(())
}
