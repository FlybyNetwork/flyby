//! Auction: sealed bids. Bidders publish only a hash of their bid, and all of them
//! put down the same, the lot's top price. Once bidding is over, whoever knows what is
//! in a seal can open it. The highest bid buys, and the price goes to the seller on
//! Stellar. Its Stellar half is `apps/auction/stellar`.
//!
//! The tokens held are always one top price for each bid still sealed, one for the
//! highest opened so far, and what was kept of bids that could not be opened.
#![cfg_attr(not(feature = "dev"), no_std)]

extern crate alloc;

use alloc::vec::Vec;
use flyby_engine::*;
use thruput_erc20_if::ERC20Client;
use thruput_sdk::crypto::sha256;
use thruput_sdk::storage::{Deletable, Map, Value};
use thruput_sdk::*;

thruput_sdk::declare_mock_contract!();

const MS: u64 = 1_000_000;
/// How often the timer looks at an auction.
pub const BEAT_MS: u32 = 1_000;
/// Without a look for this long, the session was away.
pub const AWAY_MS: u64 = 3_000;
/// How often an auction gets lost time back. It has to end even if its timer is
/// gone, or always late.
pub const MOST_STALLS: u32 = 3;
/// The lowest top price, 1 XLM: the contract pays for the storage of each bid.
pub const LEAST: i128 = 10_000_000;
/// How long bids can be opened. It is over sooner once all of them are. Without the opener a lot opens one a block for the
/// bidders' pages, and 150 of them take a slow machine more than half of this.
pub const OPENING_MS: u64 = 30_000;
/// This part of the lowest price, and at least one unit, is lost with a bid that turns out to be none, or filling a lot with them
/// would be free.
pub const FORFEIT: i128 = 10;
/// A bid sealed for the opener's old key until so long after it got a new one is nobody's fault.
pub const NEW_KEY_MS: u64 = 10_000;
/// One call surely opens or gives back as many, so who wins never hangs on how many bids there are. They take a third of its gas,
/// and most of the 64 KB of memory that it has: see `costs` in tests/auction.rs.
pub const MOST_BIDS: u32 = 150;
/// How many bidders fit in one answer of the session, which has 1,024 bytes at most.
pub const PAGE: u32 = 30;

#[contract_exception]
pub enum AuctionError {
    AlreadyInitialized = 1,
    NotAllowed = 2,
    /// The record came from a contract other than this one's on Stellar.
    Stranger = 3,
    /// There is no such auction, or it is over.
    NotHere = 4,
    BadState = 5,
    /// Bidding is over, or bids are not opened yet.
    WrongTime = 6,
    AlreadyBid = 7,
    /// There is none, or it was opened.
    NoBid = 8,
    /// This is not what was sealed.
    WrongSeal = 9,
    BadAmount = 10,
    /// It has `MOST_BIDS`.
    Full = 11,
}

/// A bid's amount and salt, sealed for whoever opens the bids: only they can read it.
pub type Copy = types::BytesM<96>;

#[contract_type]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Config {
    pub port: Address<FlybyPortClient>,
    /// The auctions' contract on Stellar.
    pub home: StellarAddress,
    pub tasks: Address<FlybyTasksClient>,
    /// What bids are paid in.
    pub token: Address<ERC20Client>,
}

#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Best {
    pub bidder: ContractAddress,
    /// Who buys, on Stellar.
    pub buyer: StellarAddress,
    pub amount: i128,
    /// When it was sealed.
    pub at: TimePoint,
}

#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Sale {
    pub seller: StellarAddress,
    /// The least a bid can be.
    pub least: i128,
    /// The most a bid can be, and what every bidder puts down.
    pub top: i128,
    /// Bids are taken until `ends`, then opened until `closes`. Both move on by as
    /// long as the session was away. Once `ends` has passed it stays, and opening
    /// starts again from when the session is back.
    pub ends: TimePoint,
    pub closes: TimePoint,
    /// The highest bid opened so far.
    pub best: Option<Best>,
    /// What the seller gets of bids that could not be opened.
    pub kept: i128,
    /// How often lost time was added.
    pub stalls: u32,
    pub over: bool,
    /// Whether it was called off.
    pub is_off: bool,
}

/// A bid that nobody has opened yet.
#[contract_type]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Bid {
    pub seal: [u8; 32],
    pub buyer: StellarAddress,
    pub at: TimePoint,
    pub copy: Copy,
}

/// How many bid, and how many of the bids are still sealed.
#[contract_type]
#[derive(Clone, Copy, Debug, Default)]
pub struct Roster {
    pub bids: u32,
    pub sealed: u32,
}

/// What the opener read in a copy.
#[contract_type]
pub struct Opened {
    pub bidder: ContractAddress,
    pub amount: i128,
    pub salt: [u8; 32],
}

#[derive(Event, Clone, Debug)]
pub struct BidEvent {
    #[topic]
    pub auction: u64,
    pub bidder: ContractAddress,
    pub seal: [u8; 32],
    pub copy: Copy,
}

#[derive(Event, Clone, Debug)]
pub struct OpenEvent {
    #[topic]
    pub auction: u64,
    pub bidder: ContractAddress,
    pub amount: i128,
}

/// The bidder got their money back, unopened: the copy did not say what is in the seal or that is
/// no bid here, nobody opened it in time, or the auction was called off.
#[derive(Event, Clone, Debug)]
pub struct RefuseEvent {
    #[topic]
    pub auction: u64,
    pub bidder: ContractAddress,
    /// What they did not get back: only if the opener was there and the bid was none.
    pub kept: i128,
}

/// The auction is over. Nobody buys if no bid was opened, or it was called off.
#[derive(Event, Clone, Debug)]
pub struct OverEvent {
    #[topic]
    pub auction: u64,
    pub best: Option<Best>,
}

/// Whoever opens the bids.
#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Reader {
    /// What copies are sealed for, an X25519 key.
    pub key: [u8; 32],
    /// When it last said that it is there, or 0 once it said that it stops.
    pub at: TimePoint,
    /// Since when it has this key.
    pub since: TimePoint,
}

/// The last look at an auction.
#[contract_type]
#[derive(Clone, Copy, Debug)]
pub struct Look {
    pub at: TimePoint,
    /// A call made up for lost time, and the timer has not looked since.
    pub by_hand: bool,
}

#[thruput_sdk::storage]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Auction {
    config: Value<Config>,
    /// Who deployed this, and opens the bids.
    opener: Value<ContractAddress>,
    reader: Value<Reader>,
    /// By delegation.
    sales: Map<u64, Value<Sale>>,
    /// When lost time was last looked for. Apart from the sale, so that a look does not
    /// clash with a bid being opened.
    looks: Map<u64, Value<Look>>,
    bids: Map<(u64, ContractAddress), Value<Bid>>,
    /// Whoever puts money in writes it exclusively, and so does whoever ends the auction:
    /// they would not see each other in one block, and the money would stay with nobody
    /// to move it.
    rosters: Map<u64, Value<Roster>>,
    /// Everyone who bid, in the order they came, `PAGE` by `PAGE`.
    bidders: Map<(u64, u32), Value<Vec<ContractAddress>>>,
}

/// What a bidder publishes while bidding is open. The salt keeps others from
/// guessing amounts until one fits.
pub fn seal(auction: u64, bidder: &ContractAddress, amount: i128, salt: &[u8; 32]) -> [u8; 32] {
    let mut bid = [0; 88];
    bid[..8].copy_from_slice(&auction.to_be_bytes());
    bid[8..40].copy_from_slice(bidder.as_slice());
    bid[40..56].copy_from_slice(&amount.to_be_bytes());
    bid[56..].copy_from_slice(salt);
    *sha256(&bid)
}

/// What was kept, then the price and the buyer if there is one. Nothing at all if the seller gets nothing.
fn encode(sale: &Sale) -> State {
    let mut bytes = [0; 76];
    let mut end = 0;
    if sale.kept > 0 || sale.best.is_some() {
        bytes[..16].copy_from_slice(&sale.kept.to_be_bytes());
        end = 16;
    }
    if let Some(best) = sale.best {
        let buyer = best.buyer.to_stellar();
        end = 32 + buyer.as_slice().len();
        bytes[16..32].copy_from_slice(&best.amount.to_be_bytes());
        bytes[32..end].copy_from_slice(buyer.as_slice());
    }
    let state = bytes[..end].try_into().ok();
    state.or_throw(AuctionError::BadState)
}

/// Whether no bid can be opened any more.
fn is_done(sale: &Sale, roster: &Roster) -> bool {
    let now = get_block_timepoint();
    now >= sale.closes || now >= sale.ends && roster.sealed == 0
}

impl Auction {
    fn check_opener(&self) {
        ensure(get_caller() == self.opener.get(), AuctionError::NotAllowed);
    }

    fn running(&self, auction: u64) -> Sale {
        let sale = self.sale(auction).filter(|sale| !sale.over);
        sale.or_throw(AuctionError::NotHere)
    }

    /// An auction whose bids can be opened now.
    fn opening(&self, auction: u64) -> Sale {
        let sale = self.running(auction);
        let now = get_block_timepoint();
        let is_time = now >= sale.ends && now < sale.closes;
        ensure(is_time, AuctionError::WrongTime);
        sale
    }

    fn roster(&self, auction: u64) -> Roster {
        let roster = self.rosters.at(&auction).try_get().none_if_missing();
        roster.unwrap_or_default()
    }

    fn page(&self, auction: u64, page: u32) -> Vec<ContractAddress> {
        let page = self.bidders.at(&(auction, page));
        page.try_get().none_if_missing().unwrap_or_default()
    }

    /// Takes a bid out of those still sealed, if it is one of them.
    fn take(&mut self, auction: u64, roster: &mut Roster, bidder: &ContractAddress) -> Option<Bid> {
        let bid = self.bid_of(auction, bidder)?;
        self.bids.at_mut(&(auction, *bidder)).delete_exclusive();
        roster.sealed -= 1;
        Some(bid)
    }

    /// Gives a bidder this much of what they put down, and has nothing more for them.
    fn pay(&self, auction: u64, bidder: &ContractAddress, amount: i128) {
        let token = self.config.get().token;
        if amount > 0 {
            token.client().transfer(bidder, amount);
        }
        FlybyTokenClient::new(&token).hold_for(auction, bidder, 0);
    }

    fn give_back(&self, auction: u64, bidder: &ContractAddress, sale: &mut Sale, kept: i128) {
        self.pay(auction, bidder, sale.top - kept);
        sale.kept += kept;
        log_event(&RefuseEvent {
            auction,
            bidder: *bidder,
            kept,
        });
    }

    /// Says that this much of what was kept is the seller's, who could not take it out otherwise if the operator went silent.
    fn hold_kept(&self, auction: u64, seller: &StellarAddress, amount: i128) {
        let token = self.config.get().token;
        FlybyTokenClient::new(&token).hold_for(auction, &seller.stand_in(), amount);
    }

    /// Counts an opened bid. Whoever is outbid gets everything back at once. Of equal
    /// bids, the first one sealed buys.
    fn count(
        &self,
        auction: u64,
        sale: &mut Sale,
        bidder: &ContractAddress,
        bid: &Bid,
        amount: i128,
    ) {
        log_event(&OpenEvent {
            auction,
            bidder: *bidder,
            amount,
        });
        let new = Best {
            bidder: *bidder,
            buyer: bid.buyer,
            amount,
            at: bid.at,
        };
        let is_best = sale
            .best
            .is_none_or(|best| (amount, best.at) > (best.amount, bid.at));
        let outbid = if is_best {
            sale.best.replace(new)
        } else {
            Some(new)
        };
        if let Some(outbid) = outbid {
            self.pay(auction, &outbid.bidder, sale.top);
        }
    }

    /// Ends the auction if all bids are open by now, and else keeps what is new.
    fn go_on(&mut self, auction: u64, sale: Sale, roster: Roster) {
        if is_done(&sale, &roster) {
            return self.finish(auction, sale, roster, true);
        }
        self.rosters.at_mut(&auction).set_exclusive(&roster);
        // Exclusive, so the higher of two bids in one block is not lost.
        self.sales.at_mut(&auction).set_exclusive(&sale);
    }

    /// An auction stands still while the session is away, or a better bid could have
    /// stayed sealed. Says whether it was.
    ///
    /// A call makes up for lost time only once until the timer looks again: a session that is
    /// short of room takes calls, but runs no timers. The timer then adds what was lost since.
    fn was_away(&mut self, auction: u64, sale: &mut Sale, by_hand: bool) -> bool {
        let at = get_block_timepoint();
        let last = self.looks.at(&auction).get();
        let gap = away_since(last.at, AWAY_MS)
            .filter(|_| !(by_hand && last.by_hand))
            .filter(|_| last.by_hand || sale.stalls < MOST_STALLS);
        if gap.is_some() || !by_hand {
            self.looks.at_mut(&auction).set(&Look { at, by_hand });
        }
        let Some(gap) = gap else {
            return false;
        };
        // Bidding never opens again: a call to `open` is public, also one that was refused.
        if at < sale.ends {
            sale.ends = TimePoint::new(*sale.ends + gap);
        }
        sale.closes = TimePoint::new(*sale.ends.max(at) + OPENING_MS * MS);
        // The timer goes on with what a call began.
        sale.stalls += u32::from(!last.by_hand);
        self.sales.at_mut(&auction).set_exclusive(sale);
        true
    }

    /// What is still sealed goes back.
    fn finish(&mut self, auction: u64, mut sale: Sale, mut roster: Roster, is_sold: bool) {
        for page in 0..roster.bids.div_ceil(PAGE) {
            if roster.sealed == 0 {
                break;
            }
            for bidder in self.page(auction, page) {
                if self.take(auction, &mut roster, &bidder).is_some() {
                    self.give_back(auction, &bidder, &mut sale, 0);
                }
            }
        }
        let Config { port, token, .. } = self.config.get();
        let mut due = sale.kept;
        if let Some(Best { bidder, amount, .. }) = sale.best {
            let price = if is_sold { amount } else { 0 };
            self.pay(auction, &bidder, sale.top - price);
            due += price;
        }
        if due > 0 {
            FlybyTokenClient::new(&token).pay_out(&sale.seller, due);
        }
        if sale.kept > 0 {
            self.hold_kept(auction, &sale.seller, 0);
        }
        sale.over = true;
        sale.is_off = !is_sold;
        sale.best = sale.best.filter(|_| is_sold);
        self.sales.at_mut(&auction).set_exclusive(&sale);
        self.rosters.at_mut(&auction).set_exclusive(&roster);
        port.client().release(auction, encode(&sale));
        log_event(&OverEvent {
            auction,
            best: sale.best,
        });
    }
}

#[contract(throws = AuctionError, emits(BidEvent, OpenEvent, RefuseEvent, OverEvent))]
impl Auction {
    pub fn initialize(&mut self, config: &Config) {
        ensure(
            self.config.try_get().none_if_missing().is_none(),
            AuctionError::AlreadyInitialized,
        );
        self.config.set_exclusive(config);
        self.opener.set_exclusive(&get_caller());
    }

    /// Sets what copies are sealed for. The opener calls it again and again, so that a page can tell a
    /// bidder who may not leave: a bid that nobody else opens can still be opened by its bidder. When it
    /// stops, it is not `here` any more. Copies are still sealed for it, as it may come back in time.
    pub fn read_with(&mut self, key: [u8; 32], here: bool) {
        self.check_opener();
        let now = get_block_timepoint();
        let at = if here { now } else { TimePoint::new(0) };
        let last = self.reader().filter(|last| last.key == key);
        let since = last.map_or(now, |last| last.since);
        self.reader.set_exclusive(&Reader { key, at, since });
    }

    pub fn reader(&self) -> Option<Reader> {
        self.reader.try_get().none_if_missing()
    }

    pub fn sale(&self, auction: u64) -> Option<Sale> {
        self.sales.at(&auction).try_get().none_if_missing()
    }

    pub fn bid_of(&self, auction: u64, bidder: &ContractAddress) -> Option<Bid> {
        let slot = self.bids.at(&(auction, *bidder));
        slot.try_get().none_if_missing()
    }

    /// Who bid, in the order they came: page 0 has the first `PAGE` of them.
    pub fn bidders(&self, auction: u64, page: u32) -> Vec<ContractAddress> {
        self.page(auction, page)
    }

    /// Seals a bid, one for each bidder, and puts down the lot's top price. `copy`
    /// lets the opener open it. If it wins, `buyer` gets the lot on Stellar.
    pub fn bid(&mut self, auction: u64, seal: [u8; 32], copy: Copy, buyer: StellarAddress) {
        let sale = self.running(auction);
        let at = get_block_timepoint();
        ensure(at < sale.ends, AuctionError::WrongTime);
        let bidder = get_caller();
        ensure(
            self.bid_of(auction, &bidder).is_none(),
            AuctionError::AlreadyBid,
        );
        let mut roster = self.roster(auction);
        ensure(roster.bids < MOST_BIDS, AuctionError::Full);
        let at_page = roster.bids / PAGE;
        let mut page = self.page(auction, at_page);
        page.push(bidder);
        self.bidders
            .at_mut(&(auction, at_page))
            .set_exclusive(&page);
        roster.bids += 1;
        roster.sealed += 1;
        self.rosters.at_mut(&auction).set_exclusive(&roster);
        let mut slot = self.bids.at_mut(&(auction, bidder));
        slot.set_exclusive(&Bid {
            seal,
            buyer,
            at,
            copy: copy.clone(),
        });
        let token = self.config.get().token;
        token
            .client()
            .transfer_from(&bidder, &get_current_address(), sale.top);
        FlybyTokenClient::new(&token).hold_for(auction, &bidder, sale.top);
        log_event(&BidEvent {
            auction,
            bidder,
            seal,
            copy,
        });
    }

    /// Opens one bid once bidding is over. Anyone can who knows what is in it, so its bidder
    /// needs no opener.
    pub fn open(&mut self, auction: u64, bidder: &ContractAddress, amount: i128, salt: [u8; 32]) {
        let mut sale = self.opening(auction);
        let mut roster = self.roster(auction);
        let bid = self.take(auction, &mut roster, bidder);
        let bid = bid.or_throw(AuctionError::NoBid);
        ensure(
            bid.seal == seal(auction, bidder, amount, &salt),
            AuctionError::WrongSeal,
        );
        ensure(
            (sale.least..=sale.top).contains(&amount),
            AuctionError::BadAmount,
        );
        self.count(auction, &mut sale, bidder, &bid, amount);
        self.go_on(auction, sale, roster);
    }

    /// Opens all that the opener could read, at once. One that is not as it was sealed, or no bid
    /// here, goes back in the same call, less a part that the seller gets. Else one person could
    /// seal many, wait for the others to open, and open only the cheapest that wins.
    pub fn open_all(&mut self, auction: u64, bids: Vec<Opened>) {
        self.check_opener();
        let mut sale = self.opening(auction);
        let mut roster = self.roster(auction);
        let since = self.reader().map(|r| *r.since + NEW_KEY_MS * MS);
        let before = sale.kept;
        for Opened {
            bidder,
            amount,
            salt,
        } in &bids
        {
            // Its bidder may have opened it first.
            let Some(bid) = self.take(auction, &mut roster, bidder) else {
                continue;
            };
            let is_right = (sale.least..=sale.top).contains(amount);
            if is_right && bid.seal == seal(auction, bidder, *amount, salt) {
                self.count(auction, &mut sale, bidder, &bid, *amount);
            } else {
                let is_known = since.is_some_and(|since| *bid.at >= since);
                let part = (sale.least / FORFEIT).max(1);
                let kept = if is_known { part } else { 0 };
                self.give_back(auction, bidder, &mut sale, kept);
            }
        }
        if sale.kept > before {
            self.hold_kept(auction, &sale.seller, sale.kept);
        }
        self.go_on(auction, sale, roster);
    }

    /// Pays the seller and sends the result home. The timer does this; anyone
    /// may, so that no auction hangs on it. If the timer had stopped, this starts
    /// it again, and the auction goes on for the time that was lost.
    pub fn settle(&mut self, auction: u64) {
        let mut sale = self.running(auction);
        if self.was_away(auction, &mut sale, true) {
            let tasks = self.config.get().tasks;
            return tasks.client().schedule(auction, BEAT_MS, u32::MAX);
        }
        let roster = self.roster(auction);
        ensure(is_done(&sale, &roster), AuctionError::WrongTime);
        self.finish(auction, sale, roster, true);
    }
}

#[contract]
impl FlybyApp for Auction {
    fn flyby_receive(
        &mut self,
        delegation: u64,
        app: &StellarAddress,
        _key: Key,
        _state: State,
        data: Data,
    ) {
        let config = self.config.get();
        ensure(config.port == get_caller(), AuctionError::NotAllowed);
        ensure(*app == config.home, AuctionError::Stranger);
        // How many milliseconds bids are taken, the lowest and the top price, and the seller.
        let data = data.as_slice().split_first_chunk();
        let (time, data) = data.or_throw(AuctionError::BadState);
        let (least, data) = data.split_first_chunk().or_throw(AuctionError::BadState);
        let (top, seller) = data.split_first_chunk().or_throw(AuctionError::BadState);
        let (least, top) = (i128::from_be_bytes(*least), i128::from_be_bytes(*top));
        ensure(
            top >= LEAST && (1..=top).contains(&least),
            AuctionError::BadState,
        );
        let ends = *get_block_timepoint() + u32::from_be_bytes(*time) as u64 * MS;
        let seller = StellarAddress::from_stellar(seller).or_throw(AuctionError::BadState);
        self.looks.at_mut(&delegation).set(&Look {
            at: get_block_timepoint(),
            by_hand: false,
        });
        self.sales.at_mut(&delegation).set_exclusive(&Sale {
            seller,
            least,
            top,
            ends: TimePoint::new(ends),
            closes: TimePoint::new(ends + OPENING_MS * MS),
            best: None,
            kept: 0,
            stalls: 0,
            over: false,
            is_off: false,
        });
        let tasks = config.tasks.client();
        tasks.schedule(delegation, BEAT_MS, u32::MAX);
    }

    /// The seller called it off on Stellar, so everyone gets their bid back. What was kept of false ones stays the seller's. That
    /// the seller asked is the operator's word: nothing here can check it.
    fn flyby_release(&mut self, delegation: u64) {
        let port = self.config.get().port;
        ensure(
            get_caller() == port.client().operator(),
            AuctionError::NotAllowed,
        );
        let sale = self.running(delegation);
        let roster = self.roster(delegation);
        self.finish(delegation, sale, roster, false);
    }
}

#[contract]
impl FlybyTick for Auction {
    fn flyby_tick(&mut self, auction: u64) -> bool {
        ensure(
            self.config.get().tasks == get_caller(),
            AuctionError::NotAllowed,
        );
        // Someone may have settled it, or the seller called it off.
        let Some(mut sale) = self.sale(auction).filter(|sale| !sale.over) else {
            return false;
        };
        if self.was_away(auction, &mut sale, false) {
            return true;
        }
        let roster = self.roster(auction);
        if !is_done(&sale, &roster) {
            return true;
        }
        self.finish(auction, sale, roster, true);
        false
    }
}
