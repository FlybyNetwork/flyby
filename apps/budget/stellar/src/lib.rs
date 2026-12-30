//! Budget on Stellar: where an owner signs what programs may spend, and for
//! how long. They spend on a session, which pays back the rest here.
#![no_std]

use flyby_stellar::HubClient;
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype,
    xdr::{FromXdr, ToXdr},
    Address, Bytes, BytesN, Env, Val, Vec,
};

#[cfg(test)]
mod test;

/// The longest a budget can run, in seconds. With the ten minutes that it waits for its first money that is
/// 3 days: its money is in the session, which an operator replaces now and then.
const LONGEST: u64 = 258_600;
/// As in the contract on the session.
const MOST: i128 = 1 << 50;
/// The most programs in one budget, as in the contract on the session.
const MANY: u32 = 8;
/// How far the clocks here and on the session can be apart, in seconds. A ledger's time may be a minute ahead.
const APART: u64 = 120;
/// The bytes for one program and one account that it paid: the two keys, and the amount.
const PAID: usize = 80;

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
    BadTotal = 7,
    /// More was spent than the owner signed for, or somebody else was paid.
    NotSigned = 8,
    /// None, too many, or two with the same key.
    BadPrograms = 9,
}

/// One that spends a budget on the session.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Program {
    /// Its key.
    pub agent: BytesN<32>,
    /// The only one that it can pay.
    pub to: BytesN<32>,
    /// The most it can spend at once. That much comes back over a minute.
    pub per_minute: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Budget {
    pub owner: Address,
    pub programs: Vec<Program>,
    /// The seconds it runs, once money is put in on the session.
    pub time: u64,
    /// The most that can be put in, and so the most that all programs can spend together.
    pub total: i128,
    /// When these terms were signed, by the ledger's clock.
    pub opened: u64,
    /// The only one who adds money on the session. The first starts the time.
    pub from: BytesN<32>,
    /// Whose session it went to. Another one uses the same numbers for its own.
    pub operator: u32,
    /// The budget's number on that session.
    pub session: u64,
    pub over: bool,
    /// None while it runs, and if the session never said an amount that these terms allow.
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

    /// Lets `programs` pay on the session for `time` seconds, out of one sum, and returns the number that
    /// the budget has among its owner's. The money is added there, `total` at most.
    pub fn open(
        env: Env,
        owner: Address,
        programs: Vec<Program>,
        time: u64,
        total: i128,
        from: BytesN<32>,
    ) -> Result<u64, Error> {
        owner.require_auth();
        if time == 0 || time > LONGEST {
            return Err(Error::BadTime);
        }
        if total <= 0 || total > MOST {
            return Err(Error::BadTotal);
        }
        let session = env.storage().instance().get(&Key::Session);
        let (operator, engine_app): (u32, BytesN<32>) = session.ok_or(Error::NoSession)?;
        if programs.is_empty() || programs.len() > MANY {
            return Err(Error::BadPrograms);
        }
        let mut data = Bytes::from(from.clone());
        data.extend_from_array(&time.to_be_bytes());
        data.extend_from_array(&total.to_be_bytes());
        data.push_back(programs.len() as u8);
        for (at, program) in programs.iter().enumerate() {
            if program.per_minute <= 0 || program.per_minute > MOST {
                return Err(Error::BadLimit);
            }
            if program.to == engine_app {
                return Err(Error::BadPayee);
            }
            let mut before = programs.iter().take(at);
            if before.any(|other| other.agent == program.agent) {
                return Err(Error::BadPrograms);
            }
            data.append(&Bytes::from(program.agent));
            data.append(&Bytes::from(program.to));
            data.extend_from_array(&program.per_minute.to_be_bytes());
        }
        data.append(&owner.clone().to_xdr(&env));
        let id = Self::budgets(env.clone(), owner.clone());
        let count = Key::Budgets(owner.clone());
        env.storage().persistent().set(&count, &(id + 1));
        let key = key(&env, &owner, id);
        let session = hub(&env).delegate_checked(
            &env.current_contract_address(),
            &key,
            &Bytes::new(&env),
            &operator,
            &engine_app,
            &data,
        );
        let budget = Budget {
            owner: owner.clone(),
            programs,
            time,
            total,
            opened: env.ledger().timestamp(),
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

    /// Stops one of a budget's programs for good. The others go on, and what this one can't spend any more stays for them. The
    /// session gets that as a record of its own, which comes back at once.
    pub fn stop(env: Env, owner: Address, id: u64, agent: BytesN<32>) -> Result<u64, Error> {
        owner.require_auth();
        let budget = Self::budget(env.clone(), owner.clone(), id)?;
        if !budget.programs.iter().any(|one| one.agent == agent) {
            return Err(Error::BadPrograms);
        }
        let (hub, here) = (hub(&env), env.current_contract_address());
        // It goes where the budget is, also if new ones go elsewhere by now.
        let lent = hub.record(&here, &key(&env, &owner, id));
        let lent = lent.ok_or(Error::NoBudget)?;
        let mut data = Bytes::from_array(&env, &budget.session.to_be_bytes());
        data.append(&Bytes::from(agent.clone()));
        Ok(hub.delegate(
            &here,
            &(owner, id, agent).to_xdr(&env),
            &Bytes::new(&env),
            &lent.operator,
            &lent.engine_app,
            &data,
        ))
    }

    /// Ends a budget whose session did not answer `end`. This moves no money: whom the program paid keeps that,
    /// and only the session can send the owner the rest, and only once.
    pub fn rollback(env: Env, owner: Address, id: u64) -> Result<(), Error> {
        owner.require_auth();
        let key = key(&env, &owner, id);
        let state = hub(&env).rollback(&env.current_contract_address(), &key);
        let budget = Self::budget(env.clone(), owner, id)?;
        let spent = match state.is_empty() {
            true => None,
            false => Some(spent(&env, &budget, &state)?),
        };
        close(&env, id, budget, spent);
        Ok(())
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

    /// The rule that Stellar holds a session to: a budget pays only whom its owner named, and no more than they signed.
    pub fn flyby_check(env: Env, key: Bytes, _old: Bytes, new: Bytes) -> Result<(), Error> {
        let (_, budget) = named(&env, &key)?;
        spent(&env, &budget, &new).map(|_| ())
    }

    pub fn flyby_undelegate(env: Env, key: Bytes, state: Bytes) -> Result<(), Error> {
        only_hub(&env);
        // What told the session to stop a program holds nothing.
        if Vec::<Val>::from_xdr(&env, &key).is_ok_and(|parts| parts.len() == 3) {
            return Ok(());
        }
        let (id, budget) = named(&env, &key)?;
        let spent = spent(&env, &budget, &state)?;
        close(&env, id, budget, Some(spent));
        Ok(())
    }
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

fn key(env: &Env, owner: &Address, id: u64) -> Bytes {
    (owner.clone(), id).to_xdr(env)
}

/// The budget that a key of the hub stands for, and its number.
fn named(env: &Env, key: &Bytes) -> Result<(u64, Budget), Error> {
    let (owner, id) = <(Address, u64)>::from_xdr(env, key).map_err(|_| Error::BadState)?;
    Ok((id, Budgets::budget(env.clone(), owner, id)?))
}

/// The most that the terms let `agent` pay `to` by now. None if the owner did not sign for these two.
fn allowed(env: &Env, budget: &Budget, agent: &[u8], to: &[u8]) -> Option<i128> {
    let mut programs = budget.programs.iter();
    let signed = programs.find(|one| agent == one.agent.to_array() && to == one.to.to_array());
    signed.map(|program| most(env, budget, program.per_minute))
}

/// What was spent in all, if the terms allow it. `state` has each program and account it paid once, in rising order.
fn spent(env: &Env, budget: &Budget, state: &Bytes) -> Result<i128, Error> {
    if state.len() % PAID as u32 != 0 {
        return Err(Error::BadState);
    }
    let (mut total, mut last) = (0_i128, [0; 64]);
    for at in (0..state.len()).step_by(PAID) {
        let mut paid = [0; PAID];
        state.slice(at..at + PAID as u32).copy_into_slice(&mut paid);
        let (names, amount) = paid.split_at(64);
        if names <= &last[..] {
            return Err(Error::BadState);
        }
        last.copy_from_slice(names);
        let amount = i128::from_be_bytes(amount.try_into().unwrap());
        let most = allowed(env, budget, &names[..32], &names[32..]).ok_or(Error::NotSigned)?;
        if amount <= 0 || amount > most {
            return Err(Error::NotSigned);
        }
        total += amount;
    }
    if total > budget.total {
        return Err(Error::NotSigned);
    }
    Ok(total)
}

/// The most that a budget's terms let a program spend by now: its limit at once, and what came back since, up to the total.
/// Over its whole time that is exact by the session's clock. One that ends early is timed by the clock here.
fn most(env: &Env, budget: &Budget, per_minute: i128) -> i128 {
    let since = env.ledger().timestamp().saturating_sub(budget.opened);
    let time = budget.time.min(since + APART);
    let rate = per_minute * (60 + i128::from(time)) / 60;
    rate.min(budget.total)
}

fn close(env: &Env, id: u64, mut budget: Budget, spent: Option<i128>) {
    (budget.over, budget.spent) = (true, spent);
    let place = Key::Budget(budget.owner.clone(), id);
    env.storage().persistent().set(&place, &budget);
}
