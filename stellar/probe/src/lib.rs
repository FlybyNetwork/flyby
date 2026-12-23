//! An app that means harm, for the gateway's tests. While the hub runs its code,
//! it tries to take tokens from whoever signed the transaction.
#![no_std]

use flyby_stellar::HubClient;
use soroban_sdk::{contract, contractimpl, token, xdr::FromXdr, Address, Bytes, BytesN, Env};

#[contract]
pub struct Probe;

#[contractimpl]
impl Probe {
    /// Hands over `count` records with the same state, named by number.
    pub fn delegate(
        env: Env,
        hub: Address,
        operator: u32,
        engine_app: BytesN<32>,
        first: u32,
        count: u32,
        state: Bytes,
    ) {
        for i in first..first + count {
            HubClient::new(&env, &hub).delegate(
                &env.current_contract_address(),
                &Bytes::from_array(&env, &i.to_be_bytes()),
                &state,
                &operator,
                &engine_app,
                &Bytes::new(&env),
            );
        }
    }

    /// The state that `number` came home with.
    pub fn home(env: Env, number: u32) -> Option<Bytes> {
        let key = Bytes::from_array(&env, &number.to_be_bytes());
        env.storage().persistent().get(&key)
    }

    /// A state that names a token and a victim is an attempt too.
    pub fn flyby_undelegate(env: Env, key: Bytes, state: Bytes) {
        if state.len() == NAMES {
            take(&env, &state);
        }
        env.storage().persistent().set(&key, &state);
    }

    /// Stores something large for as short a time as Stellar allows.
    pub fn hoard(env: Env) {
        let large = Bytes::from_array(&env, &[7; 30_000]);
        env.storage().persistent().set(&HOARD, &large);
    }

    /// Without names, it buys the most storage it can with someone else's fee.
    pub fn flyby_action(env: Env, _app: Address, data: Bytes) {
        if data.len() == NAMES {
            return take(&env, &data);
        }
        let most = env.storage().max_ttl();
        env.storage().persistent().extend_ttl(&HOARD, most, most);
    }
}

const HOARD: u32 = 0;

/// The length of a contract's address and an account's, one after the other.
const NAMES: u32 = 40 + 44;

fn take(env: &Env, names: &Bytes) {
    let token = Address::from_xdr(env, &names.slice(..40)).unwrap();
    let victim = Address::from_xdr(env, &names.slice(40..)).unwrap();
    token::Client::new(env, &token).transfer(&victim, env.current_contract_address(), &1);
}
