//! Budget on Stellar: where an owner signs what a program may spend, and for
//! how long. The program spends on a session, which pays back the rest here.
#![no_std]

use flyby_stellar::HubClient;
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype,
    xdr::{FromXdr, ToXdr},
    Address, Bytes, BytesN, Env,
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
    /// The session's contract holds the money, so it cannot be paid with it.
    BadPayee = 6,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Budget {
    pub owner: Address,
    /// The program's key on the session.
    pub agent: BytesN<32>,
    /// The only one on the session that it can pay.
    pub to: BytesN<32>,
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
    /// None while it runs, and if the session never said an amount.
    pub spent: Option<i128>,
}

#[contracttype]
enum Key {
    Hub,
    Owner,
    /// The operator and the contract on its session that holds the money.
    Session,
    /// How many an owner has had. Each counts their own, so that two who open one at the same time do not
    /// stand in each other's way.
    Budgets(Address),
    Budget(Address, u64),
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

    /// Lets `agent` pay `to` on the session for `time` seconds, and returns the number that
    /// the budget has among its owner's. The money is added there.
    pub fn open(
        env: Env,
        owner: Address,
        agent: BytesN<32>,
        to: BytesN<32>,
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
        if to == engine_app {
            return Err(Error::BadPayee);
        }
        let id = Self::budgets(env.clone(), owner.clone());
        let count = Key::Budgets(owner.clone());
        env.storage().persistent().set(&count, &(id + 1));
        let key = key(&env, &owner, id);
        let mut data = Bytes::from(from.clone());
        data.append(&Bytes::from(agent.clone()));
        data.append(&Bytes::from(to.clone()));
        data.extend_from_array(&per_minute.to_be_bytes());
        data.extend_from_array(&time.to_be_bytes());
        data.append(&owner.clone().to_xdr(&env));
        let session = hub(&env).delegate(
            &env.current_contract_address(),
            &key,
            &Bytes::new(&env),
            &operator,
            &engine_app,
            &data,
        );
        let budget = Budget {
            owner: owner.clone(),
            agent,
            to,
            per_minute,
            time,
            from,
            operator,
            session,
            over: false,
            spent: None,
        };
        let place = Key::Budget(owner, id);
        env.storage().persistent().set(&place, &budget);
        Ok(id)
    }

    /// Ends a budget early. The rest of the money comes back as if its time were up.
    pub fn end(env: Env, owner: Address, id: u64) -> Result<u32, Error> {
        owner.require_auth();
        Self::budget(env.clone(), owner.clone(), id)?;
        let key = key(&env, &owner, id);
        Ok(hub(&env).request_undelegation(&env.current_contract_address(), &key))
    }

    /// Ends a budget whose session did not answer `end`. This moves no money: whom the program paid keeps that,
    /// and only the session can send the owner the rest, and only once.
    pub fn rollback(env: Env, owner: Address, id: u64) -> Result<(), Error> {
        owner.require_auth();
        let key = key(&env, &owner, id);
        let state = hub(&env).rollback(&env.current_contract_address(), &key);
        // A session can commit anything. If it is no amount, what was spent stays unknown.
        close(&env, owner.clone(), id, &state)
            .or_else(|_| close(&env, owner, id, &Bytes::new(&env)))
    }

    /// How many budgets an owner has had. The next one gets this number.
    pub fn budgets(env: Env, owner: Address) -> u64 {
        let count = env.storage().persistent().get(&Key::Budgets(owner));
        count.unwrap_or(0)
    }

    pub fn budget(env: Env, owner: Address, id: u64) -> Result<Budget, Error> {
        let budget = env.storage().persistent().get(&Key::Budget(owner, id));
        budget.ok_or(Error::NoBudget)
    }

    pub fn flyby_undelegate(env: Env, key: Bytes, state: Bytes) -> Result<(), Error> {
        hub(&env).address.require_auth();
        let (owner, id) = <(Address, u64)>::from_xdr(&env, &key).map_err(|_| Error::BadState)?;
        close(&env, owner, id, &state)
    }
}

fn hub(env: &Env) -> HubClient<'_> {
    let storage = env.storage().instance();
    // Stellar archives a contract nobody renews: this gives it 30 more days.
    storage.extend_ttl(518_400 / 2, 518_400);
    let address: Address = storage.get(&Key::Hub).unwrap();
    HubClient::new(env, &address)
}

fn key(env: &Env, owner: &Address, id: u64) -> Bytes {
    (owner.clone(), id).to_xdr(env)
}

/// `state` is what was spent, or nothing if the budget comes back as it went.
fn close(env: &Env, owner: Address, id: u64, state: &Bytes) -> Result<(), Error> {
    let mut budget = Budgets::budget(env.clone(), owner.clone(), id)?;
    budget.over = true;
    if !state.is_empty() {
        let spent: BytesN<16> = state.clone().try_into().map_err(|_| Error::BadState)?;
        budget.spent = Some(i128::from_be_bytes(spent.to_array()));
    }
    let place = Key::Budget(owner, id);
    env.storage().persistent().set(&place, &budget);
    Ok(())
}
