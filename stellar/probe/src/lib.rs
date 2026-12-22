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

    pub fn flyby_action(env: Env, _app: Address, data: Bytes) {
        take(&env, &data);
    }
}

/// The length of a contract's address and an account's, one after the other.
const NAMES: u32 = 40 + 44;

fn take(env: &Env, names: &Bytes) {
    let token = Address::from_xdr(env, &names.slice(..40)).unwrap();
    let victim = Address::from_xdr(env, &names.slice(40..)).unwrap();
    token::Client::new(env, &token).transfer(&victim, env.current_contract_address(), &1);
}
