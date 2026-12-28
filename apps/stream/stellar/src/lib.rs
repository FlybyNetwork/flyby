//! Stream on Stellar: where a payer signs what someone earns a second, and for
//! how long. The pay builds up on a session, which sends it here.
#![no_std]

use flyby_stellar::HubClient;
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, xdr::ToXdr, Address, Bytes, BytesN, Env,
};

#[cfg(test)]
mod test;

/// The longest a stream can run, in seconds. With the ten minutes that it waits for its first money that is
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
    NoStream = 3,
    BadRate = 4,
    BadTime = 5,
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
    /// Who puts the first money in on the session, which starts the time.
    pub from: BytesN<32>,
    /// Whose session it went to. Another one uses the same numbers for its own.
    pub operator: u32,
    /// The stream's number on that session.
    pub session: u64,
    pub over: bool,
    /// All that was earned. None while it runs, and if the session never said.
    pub earned: Option<i128>,
}

#[contracttype]
enum Key {
    Hub,
    Owner,
    /// The operator and the contract on its session that holds the money.
    Session,
    Streams,
    Stream(u64),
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

    /// Lets `to` earn on the session for `time` seconds, and returns the stream's
    /// number. The money is added there.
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
        let id = Self::streams(env.clone());
        env.storage().instance().set(&Key::Streams, &(id + 1));
        let mut data = Bytes::from(from.clone());
        data.extend_from_array(&per_second.to_be_bytes());
        data.extend_from_array(&time.to_be_bytes());
        let paying = payer.clone().to_xdr(&env);
        // Accounts and contracts differ in length.
        data.push_back(paying.len() as u8);
        data.append(&paying);
        data.append(&to.clone().to_xdr(&env));
        let session = hub(&env).delegate(
            &env.current_contract_address(),
            &key(&env, id),
            &Bytes::new(&env),
            &operator,
            &engine_app,
            &data,
        );
        let stream = Stream {
            payer,
            to,
            per_second,
            time,
            from,
            operator,
            session,
            over: false,
            earned: None,
        };
        env.storage().persistent().set(&Key::Stream(id), &stream);
        Ok(id)
    }

    /// Ends a stream early. Pay builds up until the session acts on this. What was
    /// earned by then is paid out, and the rest comes back.
    pub fn end(env: Env, id: u64) -> Result<u32, Error> {
        Self::stream(env.clone(), id)?.payer.require_auth();
        Ok(hub(&env).request_undelegation(&env.current_contract_address(), &key(&env, id)))
    }

    /// Ends a stream whose session did not answer `end`. This brings back no money.
    pub fn rollback(env: Env, id: u64) -> Result<(), Error> {
        Self::stream(env.clone(), id)?.payer.require_auth();
        let state = hub(&env).rollback(&env.current_contract_address(), &key(&env, id));
        close(&env, id, &state)
    }

    /// How many streams there have been. The next one gets this number.
    pub fn streams(env: Env) -> u64 {
        env.storage().instance().get(&Key::Streams).unwrap_or(0)
    }

    pub fn stream(env: Env, id: u64) -> Result<Stream, Error> {
        let stream = env.storage().persistent().get(&Key::Stream(id));
        stream.ok_or(Error::NoStream)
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

/// `state` is what was earned, or nothing if the stream comes back as it went.
fn close(env: &Env, id: u64, state: &Bytes) -> Result<(), Error> {
    let mut stream = Streams::stream(env.clone(), id)?;
    stream.over = true;
    if !state.is_empty() {
        let earned: BytesN<16> = state.clone().try_into().map_err(|_| Error::BadState)?;
        stream.earned = Some(i128::from_be_bytes(earned.to_array()));
    }
    env.storage().persistent().set(&Key::Stream(id), &stream);
    Ok(())
}
