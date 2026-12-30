//! Auction on Stellar: keeps what is for sale and what it sold for. Bidding
//! happens on a session, which pays the seller here.
#![no_std]

use flyby_stellar::HubClient;
use soroban_sdk::{
    contract, contractclient, contracterror, contractimpl, contracttype,
    xdr::{FromXdr, ToXdr},
    Address, Bytes, BytesN, Env, String, Vec,
};

#[cfg(test)]
mod test;

/// Longest title, in bytes.
const TITLE: u32 = 80;
/// Shortest and longest time for bidding, in milliseconds. It has to fit in what is
/// left of a session, or a deposit could be stuck in one that has ended.
const SHORTEST: u32 = 10_000;
const LONGEST: u32 = 3_600_000;
/// The lowest top price, 1 XLM, as in `apps/auction/contract`.
const LEAST: i128 = 10_000_000;
/// This part of the lowest price is lost with a bid that can't be opened, and a lot takes so many bids. Both as there.
const FORFEIT: i128 = 10;
const MOST_BIDS: i128 = 150;
/// Most lots in one answer.
const PAGE: u64 = 20;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Error {
    BadState = 1,
    /// The owner has not chosen a session yet.
    NoSession = 2,
    NoLot = 3,
    BadTitle = 4,
    BadTime = 5,
    BadTop = 6,
    /// The price is not between the two that the seller signed, or more was kept than all bids can lose.
    BadPrice = 7,
    /// The lot's operator is not closed, so its session may still sell it.
    StillOpen = 8,
    /// The hub counts more for the seller than their lots sold for here. This lot's price may be in it.
    MaybePaid = 9,
    /// The lowest price is nothing, or above the top price.
    BadLeast = 10,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Lot {
    pub seller: Address,
    pub title: String,
    /// The least a bid can be. A tenth of it is lost with one that can't be opened.
    pub least: i128,
    /// The most a bid can be, and what every bidder puts down.
    pub top: i128,
    /// Whose session it went to. Another one uses the same numbers for its own.
    pub operator: u32,
    /// The auction's number on that session.
    pub auction: u64,
    pub over: bool,
    /// None while it runs, and if nobody bought.
    pub buyer: Option<Address>,
    pub price: i128,
    /// What the seller also got, of bids that couldn't be opened.
    pub kept: i128,
}

#[contracttype]
enum Key {
    Hub,
    Owner,
    /// The operator and the contract on its session that takes the bids.
    Session,
    Lots,
    Lot(u64),
    /// What a seller got for their lots on an operator's session.
    Sold(u32, Address),
}

/// The hub's own record of the same name.
#[contracttype]
pub struct Standing {
    pub number: u64,
    pub close_from: Option<u32>,
    pub closed: bool,
}

/// The hub's own record of the same name.
#[contracttype]
pub struct Account {
    pub deposited: i128,
    pub result: i128,
    pub paid: i128,
}

/// What the hub knows of an operator that went silent. Once it is closed, no new result comes.
#[contractclient(name = "ClosedClient")]
pub trait Closed {
    fn standing(env: Env, operator: u32) -> Standing;
    fn account(env: Env, operator: u32, token: Address, player: BytesN<32>) -> Account;
}

#[contract]
pub struct Auction;

#[contractimpl]
impl Auction {
    pub fn __constructor(env: Env, hub: Address, owner: Address) {
        env.storage().instance().set(&Key::Hub, &hub);
        env.storage().instance().set(&Key::Owner, &owner);
    }

    /// Chooses where auctions go. Whoever runs the session decides what becomes of
    /// them there, so this is not up to the user.
    pub fn set_session(env: Env, operator: u32, engine_app: BytesN<32>) {
        let owner: Address = env.storage().instance().get(&Key::Owner).unwrap();
        owner.require_auth();
        env.storage()
            .instance()
            .set(&Key::Session, &(operator, engine_app));
    }

    /// Puts something up for sale and returns its number. Bids from
    /// `least` to `top` are taken for `time_ms` milliseconds.
    pub fn open(
        env: Env,
        seller: Address,
        title: String,
        least: i128,
        top: i128,
        time_ms: u32,
    ) -> Result<u64, Error> {
        seller.require_auth();
        if title.is_empty() || title.len() > TITLE {
            return Err(Error::BadTitle);
        }
        if !(SHORTEST..=LONGEST).contains(&time_ms) {
            return Err(Error::BadTime);
        }
        if top < LEAST {
            return Err(Error::BadTop);
        }
        if !(1..=top).contains(&least) {
            return Err(Error::BadLeast);
        }
        let session = env.storage().instance().get(&Key::Session);
        let (operator, engine_app): (u32, BytesN<32>) = session.ok_or(Error::NoSession)?;
        let id = Self::lots(env.clone());
        env.storage().instance().set(&Key::Lots, &(id + 1));
        let mut data = Bytes::from_array(&env, &time_ms.to_be_bytes());
        data.extend_from_array(&least.to_be_bytes());
        data.extend_from_array(&top.to_be_bytes());
        data.append(&seller.clone().to_xdr(&env));
        let auction = hub(&env).delegate_checked(
            &env.current_contract_address(),
            &key(&env, id),
            &Bytes::new(&env),
            &operator,
            &engine_app,
            &data,
        );
        let lot = Lot {
            seller,
            title,
            least,
            top,
            operator,
            auction,
            over: false,
            buyer: None,
            price: 0,
            kept: 0,
        };
        env.storage().persistent().set(&Key::Lot(id), &lot);
        Ok(id)
    }

    /// Calls the auction off. Nobody buys, and bidders get their money back, but for what false bids cost.
    pub fn cancel(env: Env, id: u64) -> Result<u32, Error> {
        Self::lot(env.clone(), id)?.seller.require_auth();
        Ok(hub(&env).request_undelegation(&env.current_contract_address(), &key(&env, id)))
    }

    /// Gives a lot back to its seller once its operator is closed and the hub's wait after `cancel` is over.
    /// Bidders take their money out at the hub. A seller who may have been paid for it gets nothing back here.
    pub fn rollback(env: Env, id: u64) -> Result<(), Error> {
        let lot = Self::lot(env.clone(), id)?;
        lot.seller.require_auth();
        let hub = hub(&env);
        let closed = ClosedClient::new(&env, &hub.address);
        if !closed.standing(&lot.operator).closed {
            return Err(Error::StillOpen);
        }
        let xlm = env.deployer().with_stellar_asset([0; 4]);
        let seller = stand_in(&env, &lot.seller);
        let paid = closed.account(&lot.operator, &xlm.deployed_address(), &seller);
        // Sales and results reach Stellar in any order. Only below `least` is it sure that this lot's price is not in there.
        if paid.result > sold(&env, &lot).max(lot.least - 1) {
            return Err(Error::MaybePaid);
        }
        let state = hub.rollback(&env.current_contract_address(), &key(&env, id));
        end(&env, id, lot, &state)
    }

    /// How many lots there have been. The next one gets this number.
    pub fn lots(env: Env) -> u64 {
        env.storage().instance().get(&Key::Lots).unwrap_or(0)
    }

    pub fn lot(env: Env, id: u64) -> Result<Lot, Error> {
        let lot = env.storage().persistent().get(&Key::Lot(id));
        lot.ok_or(Error::NoLot)
    }

    /// Up to twenty lots, starting from `from`.
    pub fn page(env: Env, from: u64) -> Result<Vec<Lot>, Error> {
        let mut page = Vec::new(&env);
        let end = Self::lots(env.clone()).min(from.saturating_add(PAGE));
        for id in from..end {
            page.push_back(Self::lot(env.clone(), id)?);
        }
        Ok(page)
    }

    /// The rule that Stellar holds a session to: a buyer pays no less than the lot's `least` and no more than its `top`. Every
    /// honest end passes, as there is no other way home for a lot.
    pub fn flyby_check(env: Env, key: Bytes, _old: Bytes, new: Bytes) -> Result<(), Error> {
        let (_, lot) = named(&env, &key)?;
        sale(&env, &lot, &new).map(|_| ())
    }

    pub fn flyby_undelegate(env: Env, key: Bytes, state: Bytes) -> Result<(), Error> {
        only_hub(&env);
        let (id, lot) = named(&env, &key)?;
        end(&env, id, lot, &state)
    }
}

fn end(env: &Env, id: u64, mut lot: Lot, state: &Bytes) -> Result<(), Error> {
    lot.over = true;
    let (kept, sale) = sale(env, &lot, state)?;
    lot.kept = kept;
    if let Some((price, buyer)) = sale {
        (lot.price, lot.buyer) = (price, Some(buyer));
    }
    if lot.price > 0 || kept > 0 {
        // An honest end always lands, however high the prices.
        let all = sold(env, &lot)
            .saturating_add(lot.price)
            .saturating_add(kept);
        let key = Key::Sold(lot.operator, lot.seller.clone());
        env.storage().persistent().set(&key, &all);
    }
    env.storage().persistent().set(&Key::Lot(id), &lot);
    Ok(())
}

/// What this lot's seller got for lots here on that operator's session.
fn sold(env: &Env, lot: &Lot) -> i128 {
    let key = Key::Sold(lot.operator, lot.seller.clone());
    env.storage().persistent().get(&key).unwrap_or(0)
}

/// Under which name the session pays an address, as the hub has it.
fn stand_in(env: &Env, address: &Address) -> BytesN<32> {
    let mut named = Bytes::from_slice(env, b"flyby_stellar_v1");
    named.append(&address.clone().to_xdr(env));
    env.crypto().sha256(&named).to_bytes()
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

fn key(env: &Env, id: u64) -> Bytes {
    Bytes::from_array(env, &id.to_be_bytes())
}

/// The lot that a key of the hub stands for, and its number.
fn named(env: &Env, key: &Bytes) -> Result<(u64, Lot), Error> {
    let id: BytesN<8> = key.try_into().map_err(|_| Error::BadState)?;
    let id = u64::from_be_bytes(id.to_array());
    Ok((id, Auction::lot(env.clone(), id)?))
}

type Sale = Option<(i128, Address)>;

/// What `state` says was kept of bids, and the price and the buyer unless nobody bought.
fn sale(env: &Env, lot: &Lot, state: &Bytes) -> Result<(i128, Sale), Error> {
    if state.is_empty() {
        return Ok((0, None));
    }
    let kept = amount(state)?;
    if !(0..=(lot.least / FORFEIT).max(1).saturating_mul(MOST_BIDS)).contains(&kept) {
        return Err(Error::BadPrice);
    }
    let state = state.slice(16..);
    if state.is_empty() {
        return Ok((kept, None));
    }
    let price = amount(&state)?;
    let buyer = Address::from_xdr(env, &state.slice(16..)).map_err(|_| Error::BadState)?;
    if !(lot.least..=lot.top).contains(&price) {
        return Err(Error::BadPrice);
    }
    Ok((kept, Some((price, buyer))))
}

/// The number that `state` begins with.
fn amount(state: &Bytes) -> Result<i128, Error> {
    if state.len() < 16 {
        return Err(Error::BadState);
    }
    let bytes: BytesN<16> = state.slice(..16).try_into().map_err(|_| Error::BadState)?;
    Ok(i128::from_be_bytes(bytes.to_array()))
}
