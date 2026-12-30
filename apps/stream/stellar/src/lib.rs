//! Stream on Stellar: where a payer signs what someone earns a second, and for
//! how long. The pay builds up on a session, which sends it here.
#![no_std]

use flyby_stellar::HubClient;
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype,
    xdr::{FromXdr, ToXdr},
    Address, Bytes, BytesN, Env,
};

#[cfg(test)]
mod test;

/// The longest a stream can run, in seconds. With the ten minutes that it waits for its first money that is
/// 3 days: its money is in the session, which an operator replaces now and then.
const LONGEST: u64 = 258_600;
/// As in the contract on the session.
const MOST: i128 = 1 << 50;
/// How far the clocks here and on the session can be apart, in seconds. A ledger's time may be a minute ahead.
const APART: u64 = 120;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Error {
    BadState = 1,
    /// The contract's owner has not chosen a session yet.
    NoSession = 2,
    NoStream = 3,
    BadRate = 4,
    BadTime = 5,
    /// More was earned than the payer signed for.
    NotSigned = 6,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Stream {
    pub payer: Address,
    /// Who earns.
    pub to: Address,
    pub per_second: i128,
    /// The seconds it runs, once money is put in on the session.
    pub time: u64,
    /// When these terms were signed, by the ledger's clock.
    pub opened: u64,
    /// The only one who adds money on the session. The first starts the time.
    pub from: BytesN<32>,
    /// Whose session it went to. Another one uses the same numbers for its own.
    pub operator: u32,
    /// The stream's number on that session.
    pub session: u64,
    pub over: bool,
    /// All that was earned. None while it runs, and if the session never said an amount that these terms allow.
    pub earned: Option<i128>,
}

#[contracttype]
enum Key {
    Hub,
    Owner,
    /// The operator and the contract on its session that holds the money.
    Session,
    /// How many a payer has opened. Each counts their own, so that two who open one at the same time do not
    /// stand in each other's way.
    Streams(Address),
    Stream(Address, u64),
}

#[contract]
pub struct Streams;

#[contractimpl]
impl Streams {
    pub fn __constructor(env: Env, hub: Address, owner: Address) {
        env.storage().instance().set(&Key::Hub, &hub);
        env.storage().instance().set(&Key::Owner, &owner);
    }

    /// Chooses where streams go. Whoever runs the session decides what becomes of
    /// them there, so this is not up to the user.
    pub fn set_session(env: Env, operator: u32, engine_app: BytesN<32>) {
        let owner: Address = env.storage().instance().get(&Key::Owner).unwrap();
        owner.require_auth();
        env.storage()
            .instance()
            .set(&Key::Session, &(operator, engine_app));
    }

    /// Lets `to` earn on the session for `time` seconds, and returns the number
    /// that the stream has among its payer's. The money is added there.
    pub fn open(
        env: Env,
        payer: Address,
        to: Address,
        per_second: i128,
        time: u64,
        from: BytesN<32>,
    ) -> Result<u64, Error> {
        payer.require_auth();
        if per_second <= 0 || per_second > MOST {
            return Err(Error::BadRate);
        }
        if time == 0 || time > LONGEST {
            return Err(Error::BadTime);
        }
        let session = env.storage().instance().get(&Key::Session);
        let (operator, engine_app): (u32, BytesN<32>) = session.ok_or(Error::NoSession)?;
        let id = Self::streams(env.clone(), payer.clone());
        let count = Key::Streams(payer.clone());
        env.storage().persistent().set(&count, &(id + 1));
        let mut data = Bytes::from(from.clone());
        data.extend_from_array(&per_second.to_be_bytes());
        data.extend_from_array(&time.to_be_bytes());
        let paying = payer.clone().to_xdr(&env);
        // Accounts and contracts differ in length.
        data.push_back(paying.len() as u8);
        data.append(&paying);
        data.append(&to.clone().to_xdr(&env));
        let session = hub(&env).delegate_checked(
            &env.current_contract_address(),
            &key(&env, &payer, id),
            &Bytes::new(&env),
            &operator,
            &engine_app,
            &data,
        );
        let stream = Stream {
            payer: payer.clone(),
            to,
            per_second,
            time,
            opened: env.ledger().timestamp(),
            from,
            operator,
            session,
            over: false,
            earned: None,
        };
        let place = Key::Stream(payer, id);
        env.storage().persistent().set(&place, &stream);
        Ok(id)
    }

    /// Ends a stream early. Pay builds up until the session acts on this. What was
    /// earned by then is paid out, and the rest comes back.
    pub fn end(env: Env, payer: Address, id: u64) -> Result<u32, Error> {
        payer.require_auth();
        Self::stream(env.clone(), payer.clone(), id)?;
        let key = key(&env, &payer, id);
        Ok(hub(&env).request_undelegation(&env.current_contract_address(), &key))
    }

    /// Ends a stream whose session did not answer `end`. This moves no money: the worker keeps what was paid out,
    /// and only the session can send the worker and the payer what is still theirs, and only once.
    pub fn rollback(env: Env, payer: Address, id: u64) -> Result<(), Error> {
        payer.require_auth();
        let key = key(&env, &payer, id);
        let state = hub(&env).rollback(&env.current_contract_address(), &key);
        close(&env, id, Self::stream(env.clone(), payer, id)?, &state)
    }

    /// How many streams a payer has opened. The next one gets this number.
    pub fn streams(env: Env, payer: Address) -> u64 {
        let count = env.storage().persistent().get(&Key::Streams(payer));
        count.unwrap_or(0)
    }

    pub fn stream(env: Env, payer: Address, id: u64) -> Result<Stream, Error> {
        let stream = env.storage().persistent().get(&Key::Stream(payer, id));
        stream.ok_or(Error::NoStream)
    }

    /// The rule that Stellar holds a session to: a stream never pays faster than its payer signed.
    pub fn flyby_check(env: Env, key: Bytes, _old: Bytes, new: Bytes) -> Result<(), Error> {
        let (_, stream) = named(&env, &key)?;
        earned(&env, &stream, &new).map(|_| ())
    }

    pub fn flyby_undelegate(env: Env, key: Bytes, state: Bytes) -> Result<(), Error> {
        only_hub(&env);
        let (id, stream) = named(&env, &key)?;
        close(&env, id, stream, &state)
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

fn key(env: &Env, payer: &Address, id: u64) -> Bytes {
    (payer.clone(), id).to_xdr(env)
}

/// The stream that a key of the hub stands for, and its number.
fn named(env: &Env, key: &Bytes) -> Result<(u64, Stream), Error> {
    let (payer, id) = <(Address, u64)>::from_xdr(env, key).map_err(|_| Error::BadState)?;
    Ok((id, Streams::stream(env.clone(), payer, id)?))
}

/// The most that a stream's terms let someone earn by now. Over its whole time that is exact by the session's clock. One
/// that ends early is timed by the clock here.
fn most(env: &Env, stream: &Stream) -> i128 {
    let since = env.ledger().timestamp().saturating_sub(stream.opened);
    stream.per_second * i128::from(stream.time.min(since + APART))
}

/// What `state` says was earned, if the terms allow it. None if it says nothing.
fn earned(env: &Env, stream: &Stream, state: &Bytes) -> Result<Option<i128>, Error> {
    if state.is_empty() {
        return Ok(None);
    }
    let earned: BytesN<16> = state.try_into().map_err(|_| Error::BadState)?;
    let earned = i128::from_be_bytes(earned.to_array());
    if earned < 0 || earned > most(env, stream) {
        return Err(Error::NotSigned);
    }
    Ok(Some(earned))
}

fn close(env: &Env, id: u64, mut stream: Stream, state: &Bytes) -> Result<(), Error> {
    (stream.over, stream.earned) = (true, earned(env, &stream, state)?);
    let place = Key::Stream(stream.payer.clone(), id);
    env.storage().persistent().set(&place, &stream);
    Ok(())
}
