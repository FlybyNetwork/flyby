//! Auction: sealed bids. Bidders publish only a hash of their bid, and all of them
//! put down the same, the lot's top price. Once bidding is over, whoever knows what is
//! in a seal can open it. The highest bid buys, and the price goes to the seller on
//! Stellar. Its Stellar half is `apps/auction/stellar`.
//!
//! The tokens held are always one top price for each bid still sealed, and one for the
//! highest opened so far.
#![cfg_attr(not(feature = "dev"), no_std)]

use flyby_engine::*;
use thruput_erc20_if::ERC20Client;
use thruput_sdk::crypto::sha256;
use thruput_sdk::storage::{Balance, Deletable, Map, Value};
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
/// How long bids can be opened. It is over sooner once all of them are.
pub const OPENING_MS: u64 = 15_000;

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
    /// What is still sealed comes back once the auction is over.
    NotOver = 11,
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
    /// The most a bid can be, and what every bidder puts down.
    pub top: i128,
    /// Bids are taken until `ends`, then opened until `closes`. Both move on by as
    /// long as the session was away, but `ends` not once it has passed.
    pub ends: TimePoint,
    pub closes: TimePoint,
    /// The highest bid opened so far.
    pub best: Option<Best>,
    /// How often lost time was added.
    pub stalls: u32,
    pub over: bool,
}

/// A bid that nobody has opened yet.
#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Bid {
    pub seal: [u8; 32],
    pub buyer: StellarAddress,
    pub at: TimePoint,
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

/// Its copy did not say what is in the seal, so the bidder got everything back.
#[derive(Event, Clone, Debug)]
pub struct RefuseEvent {
    #[topic]
    pub auction: u64,
    pub bidder: ContractAddress,
}

/// The auction is over. Nobody buys if no bid was opened, or it was called off.
#[derive(Event, Clone, Debug)]
pub struct OverEvent {
    #[topic]
    pub auction: u64,
    pub best: Option<Best>,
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
    /// What copies are sealed for, an X25519 key.
    reader: Value<[u8; 32]>,
    /// By delegation.
    sales: Map<u64, Value<Sale>>,
    /// When lost time was last looked for. Apart from the sale, so that a look does not
    /// clash with a bid being opened.
    looks: Map<u64, Value<Look>>,
    bids: Map<(u64, ContractAddress), Value<Bid>>,
    /// How many bids are still sealed. A balance, so that any number can come in one block.
    sealed: Map<u64, Balance>,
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

/// The price and then the buyer, or nothing.
fn encode(best: Option<Best>) -> State {
    let mut bytes = [0; 60];
    let mut end = 0;
    if let Some(best) = best {
        let buyer = best.buyer.to_stellar();
        end = 16 + buyer.as_slice().len();
        bytes[..16].copy_from_slice(&best.amount.to_be_bytes());
        bytes[16..end].copy_from_slice(buyer.as_slice());
    }
    let state = bytes[..end].try_into().ok();
    state.or_throw(AuctionError::BadState)
}

impl Auction {
    fn find(&self, auction: u64) -> Sale {
        let sale = self.sales.at(&auction).try_get().none_if_missing();
        sale.or_throw(AuctionError::NotHere)
    }

    fn check_opener(&self) {
        ensure(get_caller() == self.opener.get(), AuctionError::NotAllowed);
    }

    fn running(&self, auction: u64) -> Sale {
        let sale = self.find(auction);
        ensure(!sale.over, AuctionError::NotHere);
        sale
    }

    fn sealed_bid(&self, auction: u64, bidder: &ContractAddress) -> Bid {
        let bid = self.bid_of(auction, bidder);
        bid.or_throw(AuctionError::NoBid)
    }

    /// Takes a bid out of those still sealed.
    fn unseal(&mut self, auction: u64, bidder: &ContractAddress) {
        self.bids.at_mut(&(auction, *bidder)).delete_exclusive();
        self.sealed.at_mut(&auction).decrease(1);
    }

    fn pay(&self, bidder: &ContractAddress, amount: i128) {
        self.config.get().token.client().transfer(bidder, amount);
    }

    /// Whether no bid can be opened any more.
    fn is_done(&self, auction: u64, sale: &Sale) -> bool {
        let now = get_block_timepoint();
        now >= sale.closes || now >= sale.ends && self.sealed.at(&auction).get() == 0
    }

    /// An auction stands still while the session is away, or a better bid could have
    /// stayed sealed. Says whether it was.
    ///
    /// A call makes up for lost time only once until the timer looks again: a session that is
    /// short of room takes calls, but runs no timers. The timer then adds what was lost since.
    fn was_away(&mut self, auction: u64, sale: &mut Sale, by_hand: bool) -> bool {
        let at = get_block_timepoint();
        let last = self.looks.at(&auction).get();
        let gap = (*at).saturating_sub(*last.at);
        let away = !(by_hand && last.by_hand)
            && gap > AWAY_MS * MS
            && (last.by_hand || sale.stalls < MOST_STALLS);
        if away || !by_hand {
            self.looks.at_mut(&auction).set(&Look { at, by_hand });
        }
        if !away {
            return false;
        }
        // Bidding never opens again: a call to `open` is public, also one that was refused.
        if at < sale.ends {
            sale.ends = TimePoint::new(*sale.ends + gap);
        }
        sale.closes = TimePoint::new(*sale.closes + gap);
        // The timer goes on with what a call began.
        sale.stalls += u32::from(!last.by_hand);
        self.sales.at_mut(&auction).set_exclusive(sale);
        true
    }

    fn finish(&mut self, auction: u64, mut sale: Sale, is_sold: bool) {
        let Config { port, token, .. } = self.config.get();
        if let Some(Best { bidder, amount, .. }) = sale.best {
            let price = if is_sold { amount } else { 0 };
            if price < sale.top {
                self.pay(&bidder, sale.top - price);
            }
            if is_sold {
                FlybyTokenClient::new(&token).exit(&sale.seller, price);
            }
        }
        sale.over = true;
        sale.best = sale.best.filter(|_| is_sold);
        self.sales.at_mut(&auction).set_exclusive(&sale);
        port.client().release(auction, encode(sale.best));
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

    /// Sets what copies are sealed for. A bid that is not opened by whoever has the
    /// key can still be opened by its bidder.
    pub fn read_with(&mut self, reader: [u8; 32]) {
        self.check_opener();
        self.reader.set_exclusive(&reader);
    }

    pub fn reader(&self) -> Option<[u8; 32]> {
        self.reader.try_get().none_if_missing()
    }

    pub fn sale(&self, auction: u64) -> Option<Sale> {
        self.sales.at(&auction).try_get().none_if_missing()
    }

    pub fn bid_of(&self, auction: u64, bidder: &ContractAddress) -> Option<Bid> {
        let slot = self.bids.at(&(auction, *bidder));
        slot.try_get().none_if_missing()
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
        let mut slot = self.bids.at_mut(&(auction, bidder));
        slot.set_exclusive(&Bid { seal, buyer, at });
        self.sealed.at_mut(&auction).lazy_increase(1);
        let token = self.config.get().token.client();
        token.transfer_from(&bidder, &get_current_address(), sale.top);
        log_event(&BidEvent {
            auction,
            bidder,
            seal,
            copy,
        });
    }

    /// Opens a bid once bidding is over. Anyone can who knows what is in it, so its bidder
    /// need not be there. Whoever is outbid gets everything back at once. Of equal
    /// bids, the first one sealed buys.
    pub fn open(&mut self, auction: u64, bidder: &ContractAddress, amount: i128, salt: [u8; 32]) {
        let mut sale = self.running(auction);
        let now = get_block_timepoint();
        ensure(
            now >= sale.ends && now < sale.closes,
            AuctionError::WrongTime,
        );
        let Bid {
            seal: sealed,
            buyer,
            at,
        } = self.sealed_bid(auction, bidder);
        ensure(
            sealed == seal(auction, bidder, amount, &salt),
            AuctionError::WrongSeal,
        );
        ensure(amount > 0 && amount <= sale.top, AuctionError::BadAmount);
        self.unseal(auction, bidder);
        log_event(&OpenEvent {
            auction,
            bidder: *bidder,
            amount,
        });
        let bid = Best {
            bidder: *bidder,
            buyer,
            amount,
            at,
        };
        let is_best = sale
            .best
            .is_none_or(|best| (amount, best.at, best.bidder) > (best.amount, at, *bidder));
        let outbid = if is_best {
            sale.best.replace(bid)
        } else {
            Some(bid)
        };
        if let Some(outbid) = outbid {
            self.pay(&outbid.bidder, sale.top);
        }
        if self.is_done(auction, &sale) {
            self.finish(auction, sale, true);
        } else if is_best {
            // Exclusive, so the higher of two bids in one block is not lost.
            self.sales.at_mut(&auction).set_exclusive(&sale);
        }
    }

    /// Gives a bid back whose copy does not open its seal. Else one person could seal
    /// many, wait for the others to open, and open only the cheapest that wins.
    pub fn refuse(&mut self, auction: u64, bidder: &ContractAddress) {
        self.check_opener();
        let sale = self.running(auction);
        self.sealed_bid(auction, bidder);
        self.unseal(auction, bidder);
        self.pay(bidder, sale.top);
        log_event(&RefuseEvent {
            auction,
            bidder: *bidder,
        });
        if self.is_done(auction, &sale) {
            self.finish(auction, sale, true);
        }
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
        ensure(self.is_done(auction, &sale), AuctionError::WrongTime);
        self.finish(auction, sale, true);
    }

    /// Gives back what was put down for a bid that nobody opened. Anyone can call it.
    pub fn refund(&mut self, auction: u64, bidder: &ContractAddress) {
        let sale = self.find(auction);
        ensure(sale.over, AuctionError::NotOver);
        self.sealed_bid(auction, bidder);
        self.unseal(auction, bidder);
        self.pay(bidder, sale.top);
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
        // How many milliseconds bids are taken, the top price, and the seller.
        let data = data.as_slice().split_first_chunk();
        let (time, data) = data.or_throw(AuctionError::BadState);
        let (top, seller) = data.split_first_chunk().or_throw(AuctionError::BadState);
        let top = i128::from_be_bytes(*top);
        ensure(top >= LEAST, AuctionError::BadState);
        let ends = *get_block_timepoint() + u32::from_be_bytes(*time) as u64 * MS;
        let seller = StellarAddress::from_stellar(seller).or_throw(AuctionError::BadState);
        self.looks.at_mut(&delegation).set(&Look {
            at: get_block_timepoint(),
            by_hand: false,
        });
        self.sales.at_mut(&delegation).set_exclusive(&Sale {
            seller,
            top,
            ends: TimePoint::new(ends),
            closes: TimePoint::new(ends + OPENING_MS * MS),
            best: None,
            stalls: 0,
            over: false,
        });
        let tasks = config.tasks.client();
        tasks.schedule(delegation, BEAT_MS, u32::MAX);
    }

    /// The seller called it off on Stellar, so everyone gets everything back. That
    /// the seller asked is the operator's word: nothing here can check it.
    fn flyby_release(&mut self, delegation: u64) {
        let port = self.config.get().port;
        ensure(
            get_caller() == port.client().operator(),
            AuctionError::NotAllowed,
        );
        let sale = self.running(delegation);
        self.finish(delegation, sale, false);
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
        if self.was_away(auction, &mut sale, false) || !self.is_done(auction, &sale) {
            return true;
        }
        self.finish(auction, sale, true);
        false
    }
}
