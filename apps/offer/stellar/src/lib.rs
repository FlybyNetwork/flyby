//! From Stellar's examples: https://github.com/stellar/soroban-examples/tree/2c482d3eafba836731fcde04569bf07aeac0aeaa/single_offer
//! Copyright 2022 Stellar Development Foundation, Apache 2.0 (see LICENSE). Changed here: the prices can go to a session.
//!
//! This contract implements trading of one token pair between one seller and
//! multiple buyer.
//! It demonstrates one of the ways of how trading might be implemented.
#![no_std]

use flyby_stellar::{record, HubClient};
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, panic_with_error, token,
    unwrap::UnwrapOptimized, Address, Bytes, BytesN, Env,
};

pub mod record;
use record::{allowed, Prices};

#[contracterror]
#[derive(Copy, Clone, Debug, PartialEq)]
pub enum Error {
    // The session committed no valid price, or one under the floor. Trades wait for the next good one.
    NoPrice = 1,
}

// While the prices are on a session: the hub that holds them, and the lowest price that counts.
#[derive(Clone)]
#[contracttype]
pub struct Lent {
    pub hub: Address,
    pub floor: Prices,
}

#[derive(Clone)]
#[contracttype]
pub enum DataKey {
    Offer,
    Lent,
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
        if buy_price == 0 || sell_price == 0 {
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
        if !allowed(offer.sell_price, offer.buy_price) {
            panic_with_error!(&e, Error::NoPrice);
        }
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
        if buy_price == 0 || sell_price == 0 {
            panic!("zero price is not allowed");
        }
        let mut offer = load_offer(&e);
        offer.seller.require_auth();
        if lent(&e).is_some() {
            panic!("prices are on a session");
        }
        offer.sell_price = sell_price;
        offer.buy_price = buy_price;
        write_offer(&e, &offer);
    }

    // Lends the prices to a session through the hub `to`, where the key `player` may change them.
    // Trades go on here, at the last prices that the session committed. Whoever commits could
    // sell all that this contract holds for next to nothing, so no trade goes under `floor`.
    // Must be authorized by seller.
    pub fn lend(
        e: Env,
        to: Address,
        operator: u32,
        engine_app: BytesN<32>,
        player: BytesN<32>,
        floor: Prices,
    ) -> u64 {
        let offer = load_offer(&e);
        offer.seller.require_auth();
        if lent(&e).is_some() {
            panic!("prices are on a session");
        }
        let prices = Prices {
            sell_price: offer.sell_price,
            buy_price: offer.buy_price,
        };
        if !allowed(floor.sell_price, floor.buy_price) || !counts(&prices, &floor) {
            panic!("the price is under the floor");
        }
        let hub = HubClient::new(&e, &to);
        let id = hub.delegate(
            &e.current_contract_address(),
            &key(&e),
            &prices.to_state(&e),
            &operator,
            &engine_app,
            &player.into(),
        );
        let lent = Lent { hub: to, floor };
        e.storage().instance().set(&DataKey::Lent, &lent);
        id
    }

    // Asks for the prices back. If the session doesn't answer, `rollback` works
    // from the ledger that this returns.
    pub fn request_undelegation(e: Env) -> u32 {
        load_offer(&e).seller.require_auth();
        let hub = HubClient::new(&e, &lent(&e).unwrap().hub);
        hub.request_undelegation(&e.current_contract_address(), &key(&e))
    }

    pub fn rollback(e: Env) {
        load_offer(&e).seller.require_auth();
        let lent = lent(&e).unwrap();
        let hub = HubClient::new(&e, &lent.hub);
        let state = hub.rollback(&e.current_contract_address(), &key(&e));
        take_back(&e, &lent, &state);
    }

    // The hub calls this when the session releases the prices.
    pub fn flyby_undelegate(e: Env, _key: Bytes, state: Bytes) {
        let lent = lent(&e).unwrap();
        lent.hub.require_auth();
        take_back(&e, &lent, &state);
    }

    // Returns the current state of the offer.
    pub fn get_offer(e: Env) -> Offer {
        load_offer(&e)
    }
}

fn load_offer(e: &Env) -> Offer {
    // Stellar archives a contract nobody renews: this gives it 30 more days.
    e.storage().instance().extend_ttl(518_400 / 2, 518_400);
    let offer = stored_offer(e);
    let Some(lent) = lent(e) else {
        return offer;
    };
    let record = HubClient::new(e, &lent.hub).record(&e.current_contract_address(), &key(e));
    match record {
        Some(record) => priced(offer, &lent, &record.state),
        None => offer,
    }
}

fn stored_offer(e: &Env) -> Offer {
    e.storage().instance().get(&DataKey::Offer).unwrap()
}

fn lent(e: &Env) -> Option<Lent> {
    e.storage().instance().get(&DataKey::Lent)
}

fn key(e: &Env) -> Bytes {
    Bytes::from_slice(e, b"prices")
}

// Whether trades may go by these prices: they are valid, and not under the floor.
fn counts(prices: &Prices, floor: &Prices) -> bool {
    allowed(prices.sell_price, prices.buy_price)
        && prices.buy_price as u64 * floor.sell_price as u64
            >= floor.buy_price as u64 * prices.sell_price as u64
}

// A session can commit anything. After prices that don't count come zeros, and nobody trades:
// the ones before may be far from what the seller wants by now.
fn priced(mut offer: Offer, lent: &Lent, state: &Bytes) -> Offer {
    let prices = Prices::from_state(state).filter(|prices| counts(prices, &lent.floor));
    (offer.sell_price, offer.buy_price) = match prices {
        Some(prices) => (prices.sell_price, prices.buy_price),
        None => (0, 0),
    };
    offer
}

fn take_back(e: &Env, lent: &Lent, state: &Bytes) {
    write_offer(e, &priced(stored_offer(e), lent, state));
    e.storage().instance().remove(&DataKey::Lent);
}

fn write_offer(e: &Env, offer: &Offer) {
    e.storage().instance().set(&DataKey::Offer, offer);
}

mod test;
