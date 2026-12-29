//! From Stellar's examples: https://github.com/stellar/soroban-examples/tree/2c482d3eafba836731fcde04569bf07aeac0aeaa/single_offer
//! Copyright 2022 Stellar Development Foundation, Apache 2.0 (see LICENSE). Changed here: the prices can go to a session.
//!
//! This contract implements trading of one token pair between one seller and
//! multiple buyer.
//! It demonstrates one of the ways of how trading might be implemented.
#![no_std]

use flyby_stellar::{record, HubClient};
use soroban_sdk::{
    contract, contractimpl, contracttype, token, unwrap::UnwrapOptimized, Address, Bytes, BytesN,
    Env,
};

pub mod record;
use record::{allowed, Prices};

#[derive(Clone)]
#[contracttype]
pub enum DataKey {
    Offer,
    // The hub that holds the prices, while they are on a session.
    Hub,
}

// Represents an offer managed by the SingleOffer contract.
// If a seller wants to sell 1000 XLM for 100 USDC the `sell_price` would be 1000
// and `buy_price` would be 100 (or 100 and 10, or any other pair of integers
// in 10:1 ratio).
#[derive(Clone)]
#[contracttype]
pub struct Offer {
    // Owner of this offer. Sells sell_token to get buy_token.
    pub seller: Address,
    pub sell_token: Address,
    pub buy_token: Address,
    // Seller-defined price of the sell token in arbitrary units.
    pub sell_price: u32,
    // Seller-defined price of the buy token in arbitrary units.
    pub buy_price: u32,
}

#[contract]
pub struct SingleOffer;

/*
How this contract should be used:

1. Call `create` once to create the offer and register its seller.
2. Seller may transfer arbitrary amounts of the `sell_token` for sale to the
   contract address for trading. They may also update the offer price.
3. Buyers may call `trade` to trade with the offer. The contract will
   immediately perform the trade and send the respective amounts of `buy_token`
   and `sell_token` to the seller and buyer respectively.
4. Seller may call `withdraw` to claim any remaining `sell_token` balance.
*/
#[contractimpl]
impl SingleOffer {
    // Creates the offer for seller for the given token pair and initial price.
    // See comment above the `Offer` struct for information on pricing.
    pub fn create(
        e: Env,
        seller: Address,
        sell_token: Address,
        buy_token: Address,
        sell_price: u32,
        buy_price: u32,
    ) {
        if e.storage().instance().has(&DataKey::Offer) {
            panic!("offer is already created");
        }
        if !allowed(sell_price, buy_price) {
            panic!("zero price is not allowed");
        }
        // Authorize the `create` call by seller to verify their identity.
        seller.require_auth();
        write_offer(
            &e,
            &Offer {
                seller,
                sell_token,
                buy_token,
                sell_price,
                buy_price,
            },
        );
    }

    // Trades `buy_token_amount` of buy_token from buyer for `sell_token` amount
    // defined by the price.
    // `min_sell_amount` defines a lower bound on the price that the buyer would
    // accept.
    // Buyer needs to authorize the `trade` call and internal `transfer` call to
    // the contract address.
    pub fn trade(e: Env, buyer: Address, buy_token_amount: i128, min_sell_token_amount: i128) {
        // Buyer needs to authorize the trade.
        buyer.require_auth();

        // Load the offer and prepare the token clients to do the trade.
        let offer = load_offer(&e);
        let sell_token_client = token::Client::new(&e, &offer.sell_token);
        let buy_token_client = token::Client::new(&e, &offer.buy_token);

        // Compute the amount of token that buyer needs to receive.
        let sell_token_amount = buy_token_amount
            .checked_mul(offer.sell_price as i128)
            .unwrap_optimized()
            / offer.buy_price as i128;

        if sell_token_amount < min_sell_token_amount {
            panic!("price is too low");
        }

        let contract = e.current_contract_address();

        // Perform the trade in 3 `transfer` steps.
        // Note, that we don't need to verify any balances - the contract would
        // just trap and roll back in case if any of the transfers fails for
        // any reason, including insufficient balance.

        // Transfer the `buy_token` from buyer to this contract.
        // This `transfer` call should be authorized by buyer.
        // This could as well be a direct transfer to the seller, but sending to
        // the contract address allows building more transparent signature
        // payload where the buyer doesn't need to worry about sending token to
        // some 'unknown' third party.
        buy_token_client.transfer(&buyer, &contract, &buy_token_amount);
        // Transfer the `sell_token` from contract to buyer.
        sell_token_client.transfer(&contract, &buyer, &sell_token_amount);
        // Transfer the `buy_token` to the seller immediately.
        buy_token_client.transfer(&contract, &offer.seller, &buy_token_amount);
    }

    // Sends amount of token from this contract to the seller.
    // This is intentionally flexible so that the seller can withdraw any
    // outstanding balance of the contract (in case if they mistakenly
    // transferred wrong token to it).
    // Must be authorized by seller.
    pub fn withdraw(e: Env, token: Address, amount: i128) {
        let offer = load_offer(&e);
        offer.seller.require_auth();
        token::Client::new(&e, &token).transfer(
            &e.current_contract_address(),
            &offer.seller,
            &amount,
        );
    }

    // Updates the price.
    // Must be authorized by seller.
    pub fn updt_price(e: Env, sell_price: u32, buy_price: u32) {
        if !allowed(sell_price, buy_price) {
            panic!("zero price is not allowed");
        }
        let mut offer = load_offer(&e);
        offer.seller.require_auth();
        if hub(&e).is_some() {
            panic!("prices are on a session");
        }
        offer.sell_price = sell_price;
        offer.buy_price = buy_price;
        write_offer(&e, &offer);
    }

    // Lends the prices to a session through the hub `to`, where the key `player` may change them.
    // Trades go on here, at the last prices that the session committed.
    // Must be authorized by seller, who trusts the session's operator with the prices.
    pub fn lend(
        e: Env,
        to: Address,
        operator: u32,
        engine_app: BytesN<32>,
        player: BytesN<32>,
    ) -> u64 {
        let offer = load_offer(&e);
        offer.seller.require_auth();
        if hub(&e).is_some() {
            panic!("prices are on a session");
        }
        e.storage().instance().set(&DataKey::Hub, &to);
        let prices = Prices {
            sell_price: offer.sell_price,
            buy_price: offer.buy_price,
        };
        HubClient::new(&e, &to).delegate(
            &e.current_contract_address(),
            &key(&e),
            &prices.to_state(&e),
            &operator,
            &engine_app,
            &player.into(),
        )
    }

    // Asks for the prices back. If the session doesn't answer, `rollback` works
    // from the ledger that this returns.
    pub fn request_undelegation(e: Env) -> u32 {
        load_offer(&e).seller.require_auth();
        hub(&e)
            .unwrap()
            .request_undelegation(&e.current_contract_address(), &key(&e))
    }

    pub fn rollback(e: Env) {
        load_offer(&e).seller.require_auth();
        let state = hub(&e)
            .unwrap()
            .rollback(&e.current_contract_address(), &key(&e));
        take_back(&e, &state);
    }

    // The hub calls this when the session releases the prices.
    pub fn flyby_undelegate(e: Env, _key: Bytes, state: Bytes) {
        hub(&e).unwrap().address.require_auth();
        take_back(&e, &state);
    }

    // Returns the current state of the offer.
    pub fn get_offer(e: Env) -> Offer {
        load_offer(&e)
    }
}

fn load_offer(e: &Env) -> Offer {
    let offer = stored_offer(e);
    let record = hub(e).and_then(|hub| hub.record(&e.current_contract_address(), &key(e)));
    match record {
        Some(record) => priced(offer, &record.state),
        None => offer,
    }
}

fn stored_offer(e: &Env) -> Offer {
    e.storage().instance().get(&DataKey::Offer).unwrap()
}

// A session can commit anything. What is no price leaves the offer as it was.
fn priced(mut offer: Offer, state: &Bytes) -> Offer {
    if let Some(prices) = Prices::from_state(state).filter(|p| allowed(p.sell_price, p.buy_price)) {
        offer.sell_price = prices.sell_price;
        offer.buy_price = prices.buy_price;
    }
    offer
}

fn take_back(e: &Env, state: &Bytes) {
    write_offer(e, &priced(stored_offer(e), state));
    e.storage().instance().remove(&DataKey::Hub);
}

fn hub(e: &Env) -> Option<HubClient<'_>> {
    let hub: Option<Address> = e.storage().instance().get(&DataKey::Hub);
    hub.map(|hub| HubClient::new(e, &hub))
}

fn key(e: &Env) -> Bytes {
    Bytes::from_slice(e, b"prices")
}

fn write_offer(e: &Env, offer: &Offer) {
    e.storage().instance().set(&DataKey::Offer, offer);
}

mod test;
