//! Auction: sealed bids. Bidders lock up a deposit and publish only a hash of
//! their bid, then show it once bidding is over. The highest bid buys, and the
//! price goes to the seller on Stellar. Its Stellar half is
//! `apps/auction/stellar`.
//!
//! The tokens held are always the deposits not yet given back, and what bidders
//! who never showed their bid left behind.
#![cfg_attr(not(feature = "dev"), no_std)]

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
/// The smallest deposit, 1 XLM: the contract pays for the storage of each bid.
pub const LEAST: i128 = 10_000_000;
/// A bid that was not shown costs this part of its deposit.
pub const FORFEIT: i128 = 10;

#[contract_exception]
pub enum AuctionError {
    AlreadyInitialized = 1,
    NotAllowed = 2,
    /// The record came from a contract other than this one's on Stellar.
    Stranger = 3,
    /// There is no such auction, or it is over.
    NotHere = 4,
    BadState = 5,
    /// Bidding is over, or bids are not shown yet.
    WrongTime = 6,
    AlreadyBid = 7,
    NoBid = 8,
    /// The bid shown is not the one that was sealed.
    WrongSeal = 9,
    BadAmount = 10,
    AlreadyShown = 11,
    /// Deposits come back once the auction is over.
    NotOver = 12,
}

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
}

#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Sale {
    pub seller: StellarAddress,
    /// Bids are taken until `shows`, then shown until `ends`. Both move on by as
    /// long as the session was away, but `shows` not once it has passed.
    pub shows: TimePoint,
    pub ends: TimePoint,
    /// The highest bid shown so far.
    pub best: Option<Best>,
    /// How often lost time was added.
    pub stalls: u32,
    pub over: bool,
}

#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Bid {
    pub seal: [u8; 32],
    pub deposit: i128,
    pub shown: bool,
}

#[derive(Event, Clone, Debug)]
pub struct BidEvent {
    #[topic]
    pub auction: u64,
    pub bidder: ContractAddress,
    pub deposit: i128,
}

#[derive(Event, Clone, Debug)]
pub struct ShowEvent {
    #[topic]
    pub auction: u64,
    pub bidder: ContractAddress,
    pub amount: i128,
}

/// The auction is over. Nobody buys if no bid was shown, or it was called off.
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
    /// By delegation.
    sales: Map<u64, Value<Sale>>,
    /// When lost time was last looked for. Apart from the sale, so that a look does not
    /// clash with a bid being shown.
    looks: Map<u64, Value<Look>>,
    bids: Map<(u64, ContractAddress), Value<Bid>>,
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

    fn running(&self, auction: u64) -> Sale {
        let sale = self.find(auction);
        ensure(!sale.over, AuctionError::NotHere);
        sale
    }

    fn sealed(&self, auction: u64, bidder: ContractAddress) -> Bid {
        let bid = self.bids.at(&(auction, bidder)).try_get().none_if_missing();
        bid.or_throw(AuctionError::NoBid)
    }

    /// An auction stands still while the session is away, or nobody could have
    /// shown a better bid. Says whether it was.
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
        // Bidding never opens again: a call to `show` is public, also one that was refused.
        if at < sale.shows {
            sale.shows = TimePoint::new(*sale.shows + gap);
        }
        sale.ends = TimePoint::new(*sale.ends + gap);
        // The timer goes on with what a call began.
        sale.stalls += u32::from(!last.by_hand);
        self.sales.at_mut(&auction).set_exclusive(sale);
        true
    }

    fn finish(&mut self, auction: u64, mut sale: Sale, best: Option<Best>) {
        sale.over = true;
        sale.best = best;
        self.sales.at_mut(&auction).set_exclusive(&sale);
        let Config { port, token, .. } = self.config.get();
        if let Some(Best { bidder, amount, .. }) = best {
            let mut bid = self.sealed(auction, bidder);
            bid.deposit -= amount;
            self.bids.at_mut(&(auction, bidder)).set_exclusive(&bid);
            FlybyTokenClient::new(&token).exit(&sale.seller, amount);
        }
        port.client().release(auction, encode(best));
        log_event(&OverEvent { auction, best });
    }
}

#[contract(throws = AuctionError, emits(BidEvent, ShowEvent, OverEvent))]
impl Auction {
    pub fn initialize(&mut self, config: &Config) {
        ensure(
            self.config.try_get().none_if_missing().is_none(),
            AuctionError::AlreadyInitialized,
        );
        self.config.set_exclusive(config);
    }

    pub fn sale(&self, auction: u64) -> Option<Sale> {
        self.sales.at(&auction).try_get().none_if_missing()
    }

    pub fn bid_of(&self, auction: u64, bidder: &ContractAddress) -> Option<Bid> {
        let slot = self.bids.at(&(auction, *bidder));
        slot.try_get().none_if_missing()
    }

    /// Seals a bid of at most `deposit`, one for each bidder. A deposit larger
    /// than the bid gives less away.
    pub fn bid(&mut self, auction: u64, seal: [u8; 32], deposit: i128) {
        let sale = self.running(auction);
        ensure(get_block_timepoint() < sale.shows, AuctionError::WrongTime);
        ensure(deposit >= LEAST, AuctionError::BadAmount);
        let bidder = get_caller();
        ensure(
            self.bid_of(auction, &bidder).is_none(),
            AuctionError::AlreadyBid,
        );
        self.bids.at_mut(&(auction, bidder)).set_exclusive(&Bid {
            seal,
            deposit,
            shown: false,
        });
        let token = self.config.get().token;
        token
            .client()
            .transfer_from(&bidder, &get_current_address(), deposit);
        log_event(&BidEvent {
            auction,
            bidder,
            deposit,
        });
    }

    /// Shows what was sealed. Of equal bids, the first one shown buys.
    pub fn show(&mut self, auction: u64, amount: i128, salt: [u8; 32], buyer: StellarAddress) {
        let mut sale = self.running(auction);
        let now = get_block_timepoint();
        ensure(
            now >= sale.shows && now < sale.ends,
            AuctionError::WrongTime,
        );
        let bidder = get_caller();
        let mut bid = self.sealed(auction, bidder);
        ensure(!bid.shown, AuctionError::AlreadyShown);
        ensure(
            bid.seal == seal(auction, &bidder, amount, &salt),
            AuctionError::WrongSeal,
        );
        ensure(amount > 0 && amount <= bid.deposit, AuctionError::BadAmount);
        bid.shown = true;
        self.bids.at_mut(&(auction, bidder)).set_exclusive(&bid);
        if sale.best.is_none_or(|best| amount > best.amount) {
            sale.best = Some(Best {
                bidder,
                buyer,
                amount,
            });
            // Exclusive, so the higher of two bids in one block is not lost.
            self.sales.at_mut(&auction).set_exclusive(&sale);
        }
        log_event(&ShowEvent {
            auction,
            bidder,
            amount,
        });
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
        ensure(get_block_timepoint() >= sale.ends, AuctionError::WrongTime);
        self.finish(auction, sale, sale.best);
    }

    /// Gives back the caller's deposit, less the price if they bought. If someone
    /// bought and the caller never showed their bid, a part stays here for
    /// good: else one person could seal many, and show only the cheapest
    /// that wins. The seller does not get it, as they may be the operator, who could
    /// leave out the others' calls to `show`.
    pub fn refund(&mut self, auction: u64) {
        let sale = self.find(auction);
        ensure(sale.over, AuctionError::NotOver);
        let bidder = get_caller();
        let Bid { deposit, shown, .. } = self.sealed(auction, bidder);
        self.bids.at_mut(&(auction, bidder)).delete_exclusive();
        // Whoever could not show theirs because the session was away loses nothing.
        let kept_back = !shown && sale.best.is_some() && sale.stalls == 0;
        let forfeit = if kept_back { deposit / FORFEIT } else { 0 };
        let token = self.config.get().token;
        if deposit > forfeit {
            token.client().transfer(&bidder, deposit - forfeit);
        }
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
        // How many milliseconds bids are taken, and then shown; then the seller.
        let data = data.as_slice().split_first_chunk();
        let (phase, seller) = data.or_throw(AuctionError::BadState);
        let phase = u32::from_be_bytes(*phase);
        let whole = phase.checked_mul(2).or_throw(AuctionError::BadState);
        let seller = StellarAddress::from_stellar(seller).or_throw(AuctionError::BadState);
        let at = get_block_timepoint();
        let now = *at;
        self.looks
            .at_mut(&delegation)
            .set(&Look { at, by_hand: false });
        self.sales.at_mut(&delegation).set_exclusive(&Sale {
            seller,
            shows: TimePoint::new(now + phase as u64 * MS),
            ends: TimePoint::new(now + whole as u64 * MS),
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
        self.finish(delegation, sale, None);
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
        if self.was_away(auction, &mut sale, false) || get_block_timepoint() < sale.ends {
            return true;
        }
        self.finish(auction, sale, sale.best);
        false
    }
}
