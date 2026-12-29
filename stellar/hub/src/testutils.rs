//! A hub with one operator on it, to test an app against.
extern crate std;

use crate::{
    stand_in, Account, ActionCall, Bundle, Commit, FlybyHub, FlybyHubClient, Key, Signature,
};
use ed25519_dalek::{Signer, SigningKey};
use soroban_sdk::{
    testutils::{Address as _, Ledger as _},
    vec,
    xdr::ToXdr,
    Address, Bytes, BytesN, Env, Symbol,
};

pub struct TestHub {
    pub chain: Env,
    pub hub: FlybyHubClient<'static>,
    pub operator: u32,
    key: SigningKey,
}

impl TestHub {
    pub fn new(chain: &Env) -> Self {
        let hub = FlybyHubClient::new(chain, &chain.register(FlybyHub, ()));
        let key = SigningKey::from_bytes(&[1; 32]);
        let signer = BytesN::from_array(chain, key.verifying_key().as_bytes());
        TestHub {
            operator: hub.register_operator(&Address::generate(chain), &vec![chain, signer], &1),
            chain: chain.clone(),
            hub,
            key,
        }
    }

    /// As if the operator had posted that contracts of its session paid `to` this much in all.
    pub fn paid_out(&self, token: &Address, to: &Address, result: i128) {
        self.chain.as_contract(&self.hub.address, || {
            let key = Key::Account(self.operator, token.clone(), stand_in(&self.chain, to));
            let account = Account {
                result,
                ..Default::default()
            };
            self.chain.storage().persistent().set(&key, &account);
        });
    }

    /// Asks the operator for a sign of life, and closes it as none comes.
    pub fn close(&self) {
        let from = self.hub.request_closing(&self.operator);
        self.chain.ledger().set_sequence_number(from);
        self.hub.close(&self.operator);
    }

    /// Commits as the operator would, and returns whether the hub took it.
    /// `action` is a number and what to send to the app itself.
    pub fn commit(
        &self,
        app: &Address,
        key: &Bytes,
        delegation: u64,
        number: u64,
        state: &Bytes,
        release: bool,
        action: Option<(u64, Bytes)>,
    ) -> bool {
        let chain = &self.chain;
        let commit = Commit {
            key: key.clone(),
            delegation,
            after: number - 1,
            number,
            state: state.clone(),
            release,
        };
        let mut actions = vec![chain];
        if let Some((number, data)) = action {
            actions.push_back(ActionCall {
                number,
                contract: app.clone(),
                data,
            });
        }
        let bundle = Bundle {
            domain: Symbol::new(chain, "flyby_bundle_v1"),
            network: chain.ledger().network_id(),
            hub: self.hub.address.clone(),
            operator: self.operator,
            app: app.clone(),
            commits: vec![chain, commit],
            actions,
        };
        let bytes: std::vec::Vec<u8> = bundle.clone().to_xdr(chain).iter().collect();
        let signature = Signature {
            signer: 0,
            signature: BytesN::from_array(chain, &self.key.sign(&bytes).to_bytes()),
        };
        let result = self.hub.try_commit(
            &bundle.operator,
            &bundle.app,
            &bundle.commits,
            &bundle.actions,
            &vec![chain, signature],
        );
        result.is_ok()
    }
}
