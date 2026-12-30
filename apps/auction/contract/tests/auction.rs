use std::cell::Cell;

use ::auction::*;
use flyby_engine::*;
use flyby_token::ERC20Client;
use thruput_sdk::stats::gas_remaining;
use thruput_sdk::*;

#[path = "../../../../engine/testapp/holds.rs"]
mod holds;
use holds::Holds;

const HOME: StellarAddress = StellarAddress::Contract([7; 32]);
const XLM: StellarAddress = StellarAddress::Contract([8; 32]);
const SELLER: StellarAddress = StellarAddress::Account([2; 32]);
/// Amounts in these tests are in whole XLM.
const ONE: i128 = 10_000_000;
const FUND: i128 = 1000;
/// What every bidder puts down.
const TOP: i128 = 500;
const TIME: u64 = 10_000;
const BEAT: u64 = BEAT_MS as u64;
const BIDDERS: [&str; 3] = ["alice", "bob", "carol"];
/// Once bidding is over, and no bid can be opened any more.
const CLOSED: u64 = TIME + OPENING_MS;

fn who(name: &str) -> ContractAddress {
    ContractAddress::named(name)
}

fn port() -> FlybyPortClient {
    FlybyPortClient::new(&who("port"))
}

fn token() -> ERC20Client {
    ERC20Client::new(&who("token"))
}

fn house() -> AuctionClient {
    AuctionClient::new(&who("auction"))
}

fn bytes<const N: u32>(bytes: &[u8]) -> types::BytesM<N> {
    bytes.try_into().unwrap()
}

fn account(name: &str) -> StellarAddress {
    StellarAddress::Account(salt(name))
}

/// What a bidder hides their bid with.
fn salt(name: &str) -> [u8; 32] {
    who(name).as_slice().try_into().unwrap()
}

struct House {
    env: TestEnvironmentHandle,
    start: u64,
    now: Cell<u64>,
    said: Holds,
}

impl House {
    /// Auction 1 opened at 0 ms, and everyone has 1,000.
    fn new() -> Self {
        Self::with(1, 1_000)
    }

    /// One whose lowest price is so many stroops, this long after the opener got its key.
    fn with(least: i128, after_ms: u64) -> Self {
        let env = TestEnvironment::no_cost();
        if std::env::var("BUILT").is_ok() {
            // What is shipped, with the gas and the memory that it takes.
            for (file, at) in [
                ("flyby_port", "port"),
                ("flyby_token", "token"),
                ("flyby_tasks", "tasks"),
                ("auction", "auction"),
            ] {
                let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../contracts/engine");
                let contract = load_rv32_contract(format!("{folder}/{file}.rv32a"));
                env.setup_create_contract(&contract);
                env.setup_create_deployment(&who(at), &contract);
            }
        } else {
            flyby_port::register_mock_contract(&env).deploy_contract_to(&who("port"));
            flyby_token::register_mock_contract(&env).deploy_contract_to(&who("token"));
            flyby_tasks::register_mock_contract(&env).deploy_contract_to(&who("tasks"));
            ::auction::register_mock_contract(&env).deploy_contract_to(&who("auction"));
        }
        let mut h = House {
            env,
            start: 0,
            now: Cell::new(0),
            said: Holds::default(),
        };
        h.run("operator", || {
            port().initialize(&who("operator"));
            token().initialize(&who("port"));
            house().initialize(&Config {
                port: Address::new(who("port")),
                home: HOME,
                tasks: Address::new(who("tasks")),
                token: Address::new(who("token")),
            });
            house().read_with([5; 32], true);
        })
        .assert_success();
        h.env.advance_block();
        h.run("operator", || port().add_token(&XLM, &who("token")))
            .assert_success();
        h.env.advance_block();
        for (n, name) in BIDDERS.into_iter().enumerate() {
            h.run("operator", move || {
                port().credit(n as u64 + 1, &XLM, &who(name), FUND * ONE)
            })
            .assert_success();
            h.env.advance_block();
            h.run(name, || {
                token().adjust_allowance(&who("auction"), FUND * ONE)
            })
            .assert_success();
        }
        let now = h
            .run("operator", get_block_timepoint)
            .assert_return_as::<TimePoint>();
        h.start = *now + after_ms * 1_000_000;
        h.at(0);
        h.receive_from(4, HOME, TIME as u32, least, TOP * ONE)
            .assert_success();
        h.at(1);
        h
    }

    fn run<R: xdr::WriteXDR + 'static>(
        &self,
        caller: &str,
        f: impl FnOnce() -> R + std::panic::UnwindSafe + 'static,
    ) -> TransactResult {
        let result = self.env.transact(|tx| tx.call(&who(caller)).run(f));
        self.said.hear(&result, &[who("token")]);
        result
    }

    /// Goes on to then, with the timer running.
    fn at(&self, ms: u64) {
        while self.now.get() + BEAT < ms {
            self.leap(self.now.get() + BEAT);
            self.tick();
        }
        self.leap(ms);
    }

    /// The same with the session away until then.
    fn leap(&self, ms: u64) {
        self.now.set(ms);
        self.env
            .advance_block_at(TimePoint::new(self.start + ms * 1_000_000));
    }

    /// What the house says it has for each, in whole XLM.
    fn kept(&self) -> [i128; 3] {
        BIDDERS.map(|name| self.said.of(who("token"), who("auction"), who(name)) / ONE)
    }

    /// What the house says it has for the seller, in whole XLM.
    fn kept_for_seller(&self) -> i128 {
        let seller = self.run("operator", || SELLER.stand_in());
        let seller = seller.assert_return_as();
        self.said.of(who("token"), who("auction"), seller) / ONE
    }

    fn balance(&self, name: &'static str) -> i128 {
        let held: i128 = self
            .run("operator", move || token().get_balance_of(&who(name)))
            .assert_return_as();
        assert_eq!(held % ONE, 0);
        held / ONE
    }

    fn receive(&self, arrival: u64, app: StellarAddress, time: u32, top: i128) -> TransactResult {
        self.receive_from(arrival, app, time, 1, top)
    }

    fn receive_from(
        &self,
        arrival: u64,
        app: StellarAddress,
        time: u32,
        least: i128,
        top: i128,
    ) -> TransactResult {
        self.run("operator", move || {
            let (time, least, top) = (time.to_be_bytes(), least.to_be_bytes(), top.to_be_bytes());
            let data = [&time[..], &least, &top, SELLER.to_stellar().as_slice()].concat();
            let (key, state) = (bytes(&[0; 8]), bytes(&[]));
            port().receive(arrival, &who("auction"), &app, key, state, bytes(&data))
        })
    }

    /// A lot takes one bid in each block.
    fn bid(&self, name: &'static str, amount: i128) -> TransactResult {
        let bid = self.bid_in_this_block(name, amount);
        self.leap(self.now.get());
        bid
    }

    fn bid_in_this_block(&self, name: &'static str, amount: i128) -> TransactResult {
        self.run(name, move || {
            let seal = seal(ID, &who(name), amount * ONE, &salt(name));
            house().bid(ID, seal, bytes(&[1; 96]), account(name))
        })
    }

    /// Opened by someone who is none of the bidders.
    fn open(&self, name: &'static str, amount: i128) -> TransactResult {
        self.run("dave", move || {
            house().open(ID, &who(name), amount * ONE, salt(name))
        })
    }

    /// All at once, as `caller`.
    fn open_all(&self, caller: &'static str, bids: Vec<(&'static str, i128)>) -> TransactResult {
        self.run(caller, move || {
            let opened = bids.into_iter().map(|(name, amount)| Opened {
                bidder: who(name),
                amount: amount * ONE,
                salt: salt(name),
            });
            house().open_all(ID, opened.collect())
        })
    }

    /// The seller called it off on Stellar.
    fn call_off(&self) -> TransactResult {
        self.run("operator", || {
            FlybyAppClient::new(&who("auction")).flyby_release(ID)
        })
    }

    /// Whose bids are still sealed, of all who bid.
    fn sealed(&self) -> Vec<ContractAddress> {
        let sealed = self.run("dave", || {
            let bidders = house().bidders(ID, 0).into_iter();
            let sealed = bidders.filter(|bidder| house().bid_of(ID, bidder).is_some());
            sealed.collect::<Vec<_>>()
        });
        sealed.assert_return_as()
    }

    fn balances(&self) -> [i128; 3] {
        BIDDERS.map(|name| self.balance(name))
    }

    fn tick(&self) -> TransactResult {
        self.run("operator", || {
            FlybyTasksClient::new(&who("tasks")).run(&who("auction"), ID)
        })
    }

    fn sale(&self) -> Sale {
        self.run("operator", || house().sale(ID))
            .assert_return_as::<Option<Sale>>()
            .unwrap()
    }
}

/// Deliveries number everything that arrives, so the auction is the fourth.
const ID: u64 = 4;

fn fails(result: TransactResult, with: AuctionError) {
    assert_eq!(result.assert_abort_as::<AuctionError>(), with);
}

fn result(ended: &TransactResult) -> Vec<u8> {
    let commits = ended.filter_events::<CommitEvent>(&who("port"));
    assert_eq!(commits.len(), 1);
    assert!(commits[0].payload().release);
    commits[0].payload().state.as_slice().to_vec()
}

/// In whole XLM, on Stellar: all that the state for Stellar says, in one payment with it.
fn seller_got(result: &TransactResult) -> i128 {
    seller_got_units(result) / ONE
}

fn seller_got_units(result: &TransactResult) -> i128 {
    result.assert_success();
    let exits = result.filter_events::<ExitEvent>(&who("token"));
    // Theirs even while Stellar has not paid it, and not the contract's, which has no key.
    for exit in &exits {
        assert_ne!(exit.topic(1).unwrap().as_ref(), who("auction").as_slice());
    }
    assert!(exits.iter().all(|e| e.payload().to == SELLER));
    let ends = result.filter_events::<CommitEvent>(&who("port"));
    let said = ends.iter().flat_map(|end| {
        let state = &end.payload().state;
        let numbers = state.as_slice().chunks_exact(16).take(2);
        numbers
            .map(|n| i128::from_be_bytes(n.try_into().unwrap()))
            .collect::<Vec<_>>()
    });
    let due = said.sum::<i128>();
    let paid: Vec<_> = exits.iter().map(|e| e.payload().amount).collect();
    assert_eq!(paid, if due > 0 { vec![due] } else { vec![] });
    due
}

#[test]
fn the_highest_bid_buys_and_the_rest_comes_back_by_itself() {
    let h = House::new();
    for (name, amount) in [("alice", 300), ("bob", 400), ("carol", 200)] {
        h.bid(name, amount).assert_success();
    }
    h.at(TIME);
    assert_eq!(h.balances(), [500; 3]);
    assert_eq!(h.balance("auction"), 1500);
    // Bids are secret, so what counts for each is what they put down.
    assert_eq!(h.kept(), [500; 3]);
    h.open("alice", 300).assert_success();
    h.at(TIME + 1);
    assert_eq!(h.balances(), [500; 3]);
    h.open("bob", 400).assert_success();
    h.at(TIME + 2);
    // Outbid, so hers is back already.
    assert_eq!(h.balances(), [1000, 500, 500]);
    assert_eq!(h.kept(), [0, 500, 500]);
    // The last one opened ends it, at once.
    let ended = h.open("carol", 200);
    ended.assert_success();
    let expected = [
        &[0; 16][..],
        &(400 * ONE).to_be_bytes(),
        account("bob").to_stellar().as_slice(),
    ]
    .concat();
    assert_eq!(result(&ended), expected);
    assert_eq!(seller_got(&ended), 400);
    h.at(TIME + 3);
    assert!(h.sale().over);
    assert_eq!(h.balances(), [1000, 600, 1000]);
    assert_eq!((h.balance("auction"), h.kept()), (0, [0; 3]));
}

#[test]
fn bids_count_only_in_their_time() {
    let h = House::new();
    h.at(TIME - 1);
    h.bid("alice", 300).assert_success();
    h.bid("carol", 200).assert_success();
    fails(h.open("alice", 300), AuctionError::WrongTime);
    h.at(TIME);
    fails(h.bid("bob", 300), AuctionError::WrongTime);
    fails(h.run("bob", || house().settle(ID)), AuctionError::WrongTime);
    h.at(CLOSED - 1);
    h.open("carol", 200).assert_success();
    h.at(CLOSED);
    fails(h.open("alice", 300), AuctionError::WrongTime);
    h.run("bob", || house().settle(ID)).assert_success();
    h.at(CLOSED + 1);
    fails(h.run("bob", || house().settle(ID)), AuctionError::NotHere);
    // The timer comes too late, and does no harm.
    h.tick().assert_success();
    fails(h.bid("bob", 300), AuctionError::NotHere);
    fails(h.open("alice", 300), AuctionError::NotHere);
    fails(
        h.open_all("operator", vec![("alice", 300)]),
        AuctionError::NotHere,
    );
    // It was not opened in time.
    assert_eq!(h.balances(), [1000, 1000, 800]);
}

#[test]
fn only_what_was_sealed_can_be_opened() {
    let h = House::new();
    h.bid("alice", 300).assert_success();
    h.bid("bob", TOP + 1).assert_success();
    h.at(1000);
    fails(h.bid("alice", 400), AuctionError::AlreadyBid);
    h.at(TIME);
    fails(h.open("alice", 301), AuctionError::WrongSeal);
    let salted = || house().open(ID, &who("alice"), 300 * ONE, salt("bob"));
    fails(h.run("alice", salted), AuctionError::WrongSeal);
    fails(h.open("bob", TOP + 1), AuctionError::BadAmount);
    fails(h.open("carol", 1), AuctionError::NoBid);
    h.open("alice", 300).assert_success();
    h.at(TIME + 1);
    fails(h.open("alice", 300), AuctionError::NoBid);
    let best = h.sale().best.unwrap();
    assert_eq!((best.bidder, best.amount), (who("alice"), 300 * ONE));
}

#[test]
fn a_bid_nobody_opened_comes_back_whole() {
    let h = House::new();
    h.bid("alice", 300).assert_success();
    h.bid("bob", 200).assert_success();
    h.at(TIME);
    h.open("bob", 200).assert_success();
    h.at(CLOSED);
    assert_eq!(seller_got(&h.tick()), 200);
    h.at(CLOSED + 1);
    assert_eq!(h.balances(), [1000, 800, 1000]);
    assert_eq!((h.balance("auction"), h.kept()), (0, [0; 3]));
    assert!(h.sealed().is_empty());
}

#[test]
fn the_opener_opens_all_at_once_and_what_it_could_not_read_goes_back() {
    let h = House::new();
    for (name, amount) in [("alice", 300), ("bob", 200), ("carol", 250)] {
        h.bid(name, amount).assert_success();
    }
    assert_eq!(h.sealed(), BIDDERS.map(who));
    let all = || {
        vec![
            ("bob", 0),
            ("alice", 300),
            ("bob", 200),
            ("carol", 251),
            ("dave", 1),
        ]
    };
    h.at(TIME - 1);
    fails(h.open_all("operator", all()), AuctionError::WrongTime);
    h.at(TIME);
    fails(h.open_all("alice", all()), AuctionError::NotAllowed);
    let ended = h.open_all("operator", all());
    assert_eq!(seller_got(&ended), 300);
    let back = ended.filter_events::<RefuseEvent>(&who("auction"));
    let back: Vec<_> = back.iter().map(|e| e.payload().bidder).collect();
    assert_eq!(back, ["bob", "carol"].map(who));
    h.at(TIME + 1);
    assert!(h.sale().over && h.sealed().is_empty());
    assert_eq!(h.balances(), [700, 1000, 1000]);
    assert_eq!((h.balance("auction"), h.kept()), (0, [0; 3]));
}

/// What each lost with a bid that was none, in whole XLM.
fn lost(result: &TransactResult) -> Vec<(ContractAddress, i128)> {
    let back = result.filter_events::<RefuseEvent>(&who("auction"));
    let back = back.iter().map(|e| (e.payload().bidder, e.payload().kept));
    back.map(|(bidder, kept)| (bidder, kept / ONE)).collect()
}

/// As long after the key as it takes for a bid that cannot be read to be the bidder's doing.
const SETTLED: u64 = NEW_KEY_MS + 1_000;

#[test]
fn a_bid_that_cannot_be_read_or_is_too_low_loses_a_tenth_of_the_lowest_price_to_the_seller() {
    let h = House::with(100 * ONE, SETTLED);
    for (name, amount) in [("alice", 100), ("bob", 99), ("carol", 300)] {
        h.bid(name, amount).assert_success();
    }
    h.at(TIME);
    // Nobody can open one that is too low.
    fails(h.open("bob", 99), AuctionError::BadAmount);
    let ended = h.open_all("operator", vec![("carol", 0), ("bob", 99), ("alice", 100)]);
    assert_eq!(lost(&ended), [(who("carol"), 10), (who("bob"), 10)]);
    assert_eq!(seller_got(&ended), 120);
    assert_eq!(result(&ended)[..16], (20 * ONE).to_be_bytes());
    assert_eq!(result(&ended)[16..32], (100 * ONE).to_be_bytes());
    h.at(TIME + 1);
    assert_eq!(h.balances(), [FUND - 100, FUND - 10, FUND - 10]);
    assert_eq!((h.balance("auction"), h.kept()), (0, [0; 3]));
}

#[test]
fn a_bid_that_is_none_costs_something_however_low_the_lowest_price_is() {
    for (least, part) in [(1, 1), (9, 1), (19, 1), (20, 2)] {
        let h = House::with(least, SETTLED);
        h.bid("alice", 200).assert_success();
        h.bid("bob", 200).assert_success();
        h.at(TIME);
        let ended = h.open_all("operator", vec![("alice", 0), ("bob", 0)]);
        assert_eq!(seller_got_units(&ended), 2 * part);
        assert_eq!(result(&ended), (2 * part).to_be_bytes());
    }
}

#[test]
fn what_was_kept_is_the_sellers_also_if_nobody_buys() {
    for is_off in [false, true] {
        let h = House::with(100 * ONE, SETTLED);
        h.bid("alice", 99).assert_success();
        h.bid("bob", 200).assert_success();
        h.at(TIME);
        h.open_all("operator", vec![("alice", 0)]).assert_success();
        h.at(TIME + 1);
        assert_eq!((h.balance("auction"), h.kept()), (TOP + 10, [0, TOP, 0]));
        assert_eq!(h.kept_for_seller(), 10);
        let ended = if is_off {
            h.call_off()
        } else {
            h.at(CLOSED);
            h.tick()
        };
        assert_eq!(seller_got(&ended), 10);
        assert_eq!(result(&ended), (10 * ONE).to_be_bytes());
        h.leap(CLOSED + 1);
        assert_eq!(h.balances(), [FUND - 10, FUND, FUND]);
        assert_eq!((h.balance("auction"), h.sale().best), (0, None));
        assert_eq!(h.kept_for_seller(), 0);
    }
}

/// It is not their doing if nobody was there to open it, or the key was lost.
#[test]
fn a_bidder_loses_nothing_with_a_bid_that_nobody_could_read() {
    let h = House::with(100 * ONE, SETTLED);
    h.bid("alice", 300).assert_success();
    h.at(CLOSED);
    assert!(lost(&h.tick()).iter().all(|&(_, kept)| kept == 0));
    h.at(CLOSED + 1);
    assert_eq!(h.balances(), [FUND; 3]);

    let h = House::with(100 * ONE, SETTLED);
    h.bid("alice", 300).assert_success();
    // Its next start, with another key.
    h.run("operator", || house().read_with([6; 32], true))
        .assert_success();
    h.at(2);
    // Her page had asked for the key before.
    h.bid("bob", 300).assert_success();
    h.at(TIME);
    let ended = h.open_all("operator", vec![("alice", 0), ("bob", 0)]);
    assert_eq!(lost(&ended), [(who("alice"), 0), (who("bob"), 0)]);
    assert_eq!(seller_got(&ended), 0);
    h.at(TIME + 1);
    assert_eq!(h.balances(), [FUND; 3]);
}

#[test]
fn filling_a_lot_with_bids_that_are_none_costs_a_tenth_of_the_lowest_price_each() {
    let crowd = &crowd()[..FULL];
    let h = House::full_with(crowd, House::with(10 * ONE, SETTLED));
    h.at(TIME);
    let all = crowd.iter().map(|&(name, _)| (name, 0)).collect();
    let ended = h.open_all("operator", all);
    assert_eq!(seller_got(&ended), FULL as i128);
    h.at(TIME + 1);
    assert_eq!(h.balance("auction"), 0);
    for (name, _) in crowd {
        assert_eq!(h.balance(name), TOP - 1);
    }
}

#[test]
fn the_opener_is_no_trouble_to_a_bidder_who_was_first() {
    let h = House::new();
    h.bid("alice", 300).assert_success();
    h.bid("bob", 200).assert_success();
    h.at(TIME);
    h.open("alice", 300).assert_success();
    h.at(TIME + 1);
    // Bob's came in unheard of.
    h.open_all("operator", vec![("alice", 0)]).assert_success();
    h.at(TIME + 2);
    assert!(!h.sale().over);
    assert_eq!(seller_got(&h.open_all("operator", vec![("bob", 200)])), 300);
    h.at(TIME + 3);
    assert_eq!(h.balances(), [700, 1000, 1000]);
}

/// Else the bids still sealed would lapse, though nobody had the time to open them.
#[test]
fn the_opener_ends_nothing_that_the_session_kept_waiting() {
    let h = House::new();
    h.bid("alice", 300).assert_success();
    h.bid("bob", 200).assert_success();
    h.at(TIME - 1_000);
    h.tick().assert_success();
    h.leap(CLOSED + 4_000);
    fails(
        h.open_all("operator", vec![("bob", 0)]),
        AuctionError::WrongTime,
    );
    h.tick().assert_success();
    h.leap(CLOSED + 4_001);
    let ended = h.open_all("operator", vec![("bob", 0), ("alice", 300)]);
    assert_eq!(seller_got(&ended), 300);
}

const FULL: usize = MOST_BIDS as usize;

/// Each bidder with a name of its own, and what it bids. No two bid the same.
fn crowd() -> Vec<(&'static str, i128)> {
    let names = (0..=FULL).map(|i| format!("bidder {i}"));
    let names = names.map(|name| &*Box::leak(name.into_boxed_str()));
    names
        .enumerate()
        .map(|(i, name)| (name, (i * 37 % 211) as i128 + 1))
        .collect()
}

impl House {
    /// A lot with as many bids as it takes.
    fn full(crowd: &[(&'static str, i128)]) -> House {
        Self::full_with(crowd, House::new())
    }

    fn full_with(crowd: &[(&'static str, i128)], h: House) -> House {
        for (n, &(name, amount)) in crowd.iter().enumerate() {
            let credit = move || port().credit(n as u64 + 5, &XLM, &who(name), TOP * ONE);
            h.run("operator", credit).assert_success();
            h.leap(1);
            let allow = || token().adjust_allowance(&who("auction"), TOP * ONE);
            h.run(name, allow).assert_success();
            h.leap(1);
            let bid = h.bid(name, amount);
            if n < FULL {
                bid.assert_success();
            } else {
                fails(bid, AuctionError::Full);
            }
        }
        h
    }
}

#[test]
fn a_lot_full_of_bids_is_opened_in_one_call_and_the_highest_wins() {
    let crowd = crowd();
    let h = House::full(&crowd);
    h.at(TIME);
    let taken = crowd[..FULL].to_vec();
    let mut found = Vec::new();
    for page in 0.. {
        let page = h.run("dave", move || house().bidders(ID, page));
        let page = page.assert_return_as::<Vec<ContractAddress>>();
        if page.is_empty() {
            break;
        }
        found.extend(page);
    }
    assert_eq!(
        found,
        taken.iter().map(|(name, _)| who(name)).collect::<Vec<_>>()
    );
    let most = taken
        .iter()
        .max_by_key(|(_, amount)| *amount)
        .copied()
        .unwrap();
    assert_eq!(seller_got(&h.open_all("operator", taken.clone())), most.1);
    h.at(TIME + 1);
    assert_eq!(h.balance("auction"), 0);
    for (name, _) in taken {
        assert_eq!(
            h.balance(name),
            TOP - if name == most.0 { most.1 } else { 0 }
        );
    }
}

#[test]
fn a_lot_full_of_bids_that_nobody_opened_gives_them_all_back() {
    let crowd = &crowd()[..FULL];
    let h = House::full(crowd);
    // The timer does it.
    h.at(TIME + OPENING_MS + 2 * BEAT);
    let sale = h.sale();
    assert!(sale.over && !sale.is_off);
    assert_eq!(h.balance("auction"), 0);
    for (name, _) in crowd {
        assert_eq!(h.balance(name), TOP);
    }
}

#[test]
fn a_lot_full_of_bids_can_be_called_off() {
    let crowd = &crowd()[..FULL];
    let h = House::full(crowd);
    let off = || FlybyAppClient::new(&who("auction")).flyby_release(ID);
    h.run("operator", off).assert_success();
    h.leap(1);
    assert!(h.sale().is_off);
    assert_eq!(h.balance("auction"), 0);
    for (name, _) in crowd {
        assert_eq!(h.balance(name), TOP);
    }
}

#[test]
fn a_lot_full_of_bids_that_cannot_be_read_gives_them_all_back() {
    let crowd = &crowd()[..FULL];
    let h = House::full(crowd);
    h.at(TIME);
    let all = crowd.iter().map(|&(name, _)| Opened {
        bidder: who(name),
        amount: 0,
        salt: [0; 32],
    });
    let all: Vec<_> = all.collect();
    h.run("operator", || house().open_all(ID, all))
        .assert_success();
    h.at(TIME + 1);
    let sale = h.sale();
    assert!(sale.over && sale.best.is_none());
    assert_eq!(h.balance("auction"), 0);
    for (name, _) in crowd {
        assert_eq!(h.balance(name), TOP);
    }
}

/// The gateway runs a timer with 25 million gas.
const MOST_GAS: u64 = 15_000_000;

#[test]
fn the_timer_of_a_lot_full_of_bids_leaves_gas_to_spare() {
    // Late enough that a part of each is kept.
    let h = House::full_with(&crowd()[..FULL], House::with(10 * ONE, SETTLED));
    h.at(CLOSED + 1);
    let ran = h.run("operator", || {
        let before = gas_remaining();
        FlybyTasksClient::new(&who("tasks")).run(&who("auction"), ID);
        before - gas_remaining()
    });
    h.leap(CLOSED + 2);
    assert!(h.sale().over);
    let gas = ran.assert_return_as::<u64>();
    println!("{gas} gas");
    assert!(gas < MOST_GAS, "{gas}");
}

/// `BUILT=1 cargo test -p auction costs -- --ignored --nocapture` measures what was built last, with `BIDS=100` for so many.
#[test]
#[ignore = "a measurement"]
fn costs() {
    let gas = |h: &House, by: &str, call: Box<dyn FnOnce() + std::panic::UnwindSafe>| {
        let ran = h.run(by, move || {
            let before = gas_remaining();
            call();
            before - gas_remaining()
        });
        ran.assert_return_as::<u64>()
    };
    let bids = std::env::var("BIDS").map_or(FULL, |bids| bids.parse().unwrap());
    let crowd = &crowd()[..bids];
    let h = House::full(&crowd[..bids - 1]);
    let (last, amount) = crowd[bids - 1];
    let credit = move || port().credit(bids as u64 + 4, &XLM, &who(last), TOP * ONE);
    h.run("operator", credit).assert_success();
    h.leap(1);
    h.run(last, || {
        token().adjust_allowance(&who("auction"), TOP * ONE)
    });
    h.leap(1);
    let bid = move || {
        let seal = seal(ID, &who(last), amount * ONE, &salt(last));
        house().bid(ID, seal, bytes(&[1; 96]), account(last))
    };
    println!("the last bid: {} gas", gas(&h, last, Box::new(bid)));
    h.leap(1);
    let read = || drop(house().bidders(ID, 0));
    println!(
        "reading a page of bidders: {} gas",
        gas(&h, "operator", Box::new(read))
    );
    h.at(TIME);
    let opened = |some: usize, salted: fn(&str) -> [u8; 32]| {
        let all = crowd[..some].iter().map(|&(name, amount)| Opened {
            bidder: who(name),
            amount: amount * ONE,
            salt: salted(name),
        });
        let all: Vec<_> = all.collect();
        Box::new(move || house().open_all(ID, all))
    };
    println!(
        "opening all: {} gas",
        gas(&h, "operator", opened(bids, salt))
    );
    let off = || {
        let app = FlybyAppClient::new(&who("auction"));
        app.flyby_release(ID)
    };
    // Late enough that a part of each is kept.
    let full = || House::full_with(crowd, House::with(10 * ONE, SETTLED));
    for some in [bids, bids / 2] {
        let h = full();
        h.at(TIME);
        let refused = gas(&h, "operator", opened(some, |_| [0; 32]));
        println!("refusing {some}: {refused} gas");
        if some < bids {
            h.at(TIME + 1);
            let rest = gas(&h, "operator", Box::new(off));
            println!("calling it off with the rest: {rest} gas");
        }
    }
    let h = full();
    println!("calling it off: {} gas", gas(&h, "operator", Box::new(off)));
}

#[test]
fn a_right_seal_over_nothing_or_too_much_goes_back_and_one_over_the_top_price_buys() {
    let h = House::new();
    let all = vec![("alice", 0), ("bob", TOP + 1), ("carol", TOP)];
    for &(name, amount) in &all {
        h.bid(name, amount).assert_success();
    }
    h.at(TIME);
    h.open_all("operator", all.clone()).assert_success();
    h.at(TIME + 1);
    let best = h.sale().best.unwrap();
    assert_eq!((best.bidder, best.amount), (who("carol"), TOP * ONE));
    assert_eq!(h.balances(), [FUND, FUND, FUND - TOP]);

    // Without another bid nobody buys.
    let h = House::new();
    h.bid("alice", 0).assert_success();
    h.at(TIME);
    h.open_all("operator", vec![("alice", 0)]).assert_success();
    h.at(TIME + 1);
    assert_eq!((h.sale().best, h.balances()), (None, [FUND; 3]));
}

#[test]
fn a_seal_copied_from_another_bidder_opens_nothing() {
    let h = House::new();
    h.run("bob", || {
        let seal = seal(ID, &who("alice"), 300, &salt("alice"));
        house().bid(ID, seal, bytes(&[]), account("bob"))
    })
    .assert_success();
    h.at(TIME);
    let copied = || house().open(ID, &who("bob"), 300, salt("alice"));
    fails(h.run("bob", copied), AuctionError::WrongSeal);
}

#[test]
fn of_two_bids_in_one_block_one_counts_and_the_other_costs_nothing() {
    let h = House::new();
    h.bid_in_this_block("alice", 100).assert_success();
    assert!(!h.bid_in_this_block("bob", 300).is_success());
    h.at(2);
    assert_eq!([h.balance("alice"), h.balance("bob")], [FUND - TOP, FUND]);
    // The session sends it again in a later block.
    h.bid("bob", 300).assert_success();
    assert_eq!(h.sealed(), [who("alice"), who("bob")]);
    assert_eq!(h.balance("auction"), 2 * TOP);
}

#[test]
fn two_bids_opened_in_one_block_do_not_both_win() {
    let h = House::new();
    for (name, amount) in [("alice", 300), ("bob", 200), ("carol", 100)] {
        h.bid(name, amount).assert_success();
    }
    h.at(TIME);
    h.open("alice", 300).assert_success();
    // The session sends it again in a later block, where it is not the best.
    assert!(!h.open("bob", 200).is_success());
    h.at(TIME + 1);
    h.open("bob", 200).assert_success();
    h.at(TIME + 2);
    assert_eq!(h.sale().best.unwrap().amount, 300 * ONE);
}

#[test]
fn the_first_of_equal_bids_to_be_sealed_buys() {
    for order in [["alice", "bob", "carol"], ["carol", "bob", "alice"]] {
        let h = House::new();
        h.bid("alice", 300).assert_success();
        h.at(2);
        h.bid("bob", 300).assert_success();
        h.at(3);
        h.bid("carol", 300).assert_success();
        for (n, name) in order.into_iter().enumerate() {
            h.at(TIME + n as u64);
            h.open(name, 300).assert_success();
        }
        h.at(TIME + 9);
        assert_eq!(h.sale().best.unwrap().bidder, who("alice"));
    }
}

#[test]
fn a_bid_of_nothing_or_too_much_cannot_win() {
    let h = House::new();
    h.bid("alice", 0).assert_success();
    h.bid("bob", -1).assert_success();
    h.bid("carol", TOP).assert_success();
    h.at(TIME);
    fails(h.open("alice", 0), AuctionError::BadAmount);
    fails(h.open("bob", -1), AuctionError::BadAmount);
    h.open("carol", TOP).assert_success();
    h.at(CLOSED);
    assert_eq!(seller_got(&h.tick()), TOP);
    h.at(CLOSED + 1);
    assert_eq!(h.balance("carol"), FUND - TOP);
}

#[test]
fn an_auction_called_off_gives_everything_back() {
    let h = House::new();
    h.bid("alice", 300).assert_success();
    h.bid("bob", 200).assert_success();
    h.at(TIME);
    h.open("alice", 300).assert_success();
    h.at(TIME + 1);
    let release = || FlybyAppClient::new(&who("auction")).flyby_release(ID);
    fails(h.run("alice", release), AuctionError::NotAllowed);
    let ended = h.run("operator", release);
    assert_eq!(seller_got(&ended), 0);
    assert!(result(&ended).is_empty());
    h.at(TIME + 2);
    let sale = h.sale();
    assert_eq!((sale.best, sale.over, sale.is_off), (None, true, true));
    assert_eq!(h.balances(), [FUND; 3]);
    h.tick().assert_success();
}

/// Of whoever puts money in and whoever ends the auction, only one gets into a block.
#[test]
fn a_bid_in_the_same_block_as_a_call_off_leaves_no_money_behind() {
    for (is_first, others) in [(true, 0), (true, 1), (false, 0), (false, 1)] {
        let h = House::new();
        for name in &BIDDERS[1..][..others] {
            h.bid(name, 200).assert_success();
        }
        if is_first {
            h.bid_in_this_block("alice", 300).assert_success();
            assert!(!h.call_off().is_success());
            assert!(!h.sale().over);
        } else {
            h.call_off().assert_success();
            assert!(!h.bid_in_this_block("alice", 300).is_success());
        }
        // The session sends the other one again in a later block.
        h.leap(2);
        if is_first {
            h.call_off().assert_success();
        } else {
            fails(h.bid_in_this_block("alice", 300), AuctionError::NotHere);
        }
        h.leap(3);
        assert!(h.sale().is_off);
        assert_eq!((h.balance("auction"), h.balances()), (0, [FUND; 3]));
    }
}

#[test]
fn a_call_off_in_the_middle_of_a_rush_leaves_no_money_behind() {
    let h = House::new();
    let mut waiting = crowd()[..FULL].to_vec();
    let all = waiting.clone();
    for (n, &(name, _)) in all.iter().enumerate() {
        let credit = move || port().credit(n as u64 + 5, &XLM, &who(name), TOP * ONE);
        h.run("operator", credit).assert_success();
        h.leap(1);
        let allow = || token().adjust_allowance(&who("auction"), TOP * ONE);
        h.run(name, allow).assert_success();
        h.leap(1);
    }
    let (mut block, mut taken) = (0, 0);
    while !h.sale().over {
        block += 1;
        assert!(block < FULL, "it is never called off");
        // It is sent again and again as well, and comes first only in the end.
        if block > FULL / 2 + 5 {
            h.call_off().assert_success();
        }
        let before = taken;
        for &(name, amount) in &waiting[..3] {
            taken += h.bid_in_this_block(name, amount).is_success() as usize;
        }
        assert_eq!(taken - before, (block <= FULL / 2 + 5) as usize);
        if block > FULL / 2 && taken > before {
            assert!(!h.call_off().is_success());
        }
        waiting.drain(..taken - before);
        h.leap(1 + block as u64);
    }
    assert_eq!(taken, FULL / 2 + 5);
    fails(h.bid(waiting[0].0, 1), AuctionError::NotHere);
    assert_eq!(h.balance("auction"), 0);
    for (name, _) in all {
        assert_eq!(h.balance(name), TOP);
    }
}

#[test]
fn an_auction_stands_still_while_the_session_is_away() {
    let h = House::new();
    h.bid("alice", 400).assert_success();
    h.at(6_000);
    // Four seconds of bidding were left, and still are.
    h.leap(9_500);
    h.tick().assert_success();
    h.at(TIME + 2_000);
    h.bid("bob", 300).assert_success();
    h.at(TIME + 6_000);
    h.open("bob", 300).assert_success();
    // Away again, until long after the end: Alice's can still be opened.
    h.leap(20 * TIME);
    let back = h.tick();
    back.assert_success();
    assert!(back.filter_events::<CommitEvent>(&who("port")).is_empty());
    h.at(20 * TIME + 1_000);
    assert!(!h.sale().over);
    h.open("alice", 400).assert_success();
    h.at(20 * TIME + 1_001);
    assert_eq!(h.sale().best.unwrap().bidder, who("alice"));
    assert_eq!(h.balances(), [600, 1000, 1000]);
}

/// Whoever opens bids counts back from `closes`, and until then all top prices are held.
#[test]
fn opening_takes_as_long_as_ever_after_the_session_was_away() {
    // Back before the end, and after it: gone long before it, just before it, and while bids were opened.
    for (last, back) in [
        (1_000, 6_000),
        (1_000, 60_000),
        (TIME - 100, TIME + 5_000),
        (TIME + 9_000, 60_000),
    ] {
        for by_hand in [false, true] {
            let h = House::new();
            h.bid("alice", 300).assert_success();
            h.at(last);
            // The second time is after the end in any case.
            for (back, by_hand) in [(back, by_hand), (back + OPENING_MS - 1, false)] {
                let ends = *h.sale().ends;
                h.leap(back);
                if by_hand {
                    h.run("bob", || house().settle(ID)).assert_success();
                } else {
                    h.tick().assert_success();
                }
                let at = h.start + back * 1_000_000;
                h.leap(back + 1);
                let sale = h.sale();
                assert_eq!(*sale.ends > ends, at < ends);
                assert_eq!(*sale.closes, at.max(*sale.ends) + OPENING_MS * 1_000_000);
            }
        }
    }
}

#[test]
fn only_over_three_seconds_count_as_away_and_only_three_times() {
    let h = House::new();
    h.at(1_000);
    h.tick().assert_success();
    let ends = *h.sale().ends;
    let mut now = 1_000;
    for (away, added) in [(3_000, 0), (3_001, 1), (3_001, 2), (3_001, 3), (3_001, 3)] {
        now += away;
        h.leap(now);
        h.tick().assert_success();
        h.leap(now + 1);
        assert_eq!(*h.sale().ends, ends + added * 3_001_000_000);
    }
}

#[test]
fn bidding_is_over_at_its_very_end() {
    let h = House::new();
    h.at(6_000);
    h.tick().assert_success();
    // Away long enough for more time, had there been any left.
    h.leap(TIME);
    h.tick().assert_success();
    h.leap(TIME + 1);
    fails(h.bid("bob", 300), AuctionError::WrongTime);
}

/// A refused `open` is public too, and so is the bid in it.
#[test]
fn bidding_never_opens_again() {
    for (back, opened) in [(TIME + 4_000, true), (CLOSED + 4_000, false)] {
        let h = House::new();
        h.bid("alice", 300).assert_success();
        h.bid("carol", 100).assert_success();
        h.at(TIME - 1_000);
        h.tick().assert_success();
        // The session is away as bidding ends, and Alice's is the first call after it.
        h.leap(back);
        assert_eq!(h.open("alice", 300).is_success(), opened);
        h.leap(back + 1);
        h.tick().assert_success();
        h.leap(back + 2);
        fails(h.bid("bob", 301), AuctionError::WrongTime);
        // Nor does she lose by it.
        assert_eq!(h.open("alice", 300).is_success(), !opened);
        h.at(back + OPENING_MS + 10_000);
        assert_eq!(h.sale().best.unwrap().bidder, who("alice"));
        assert!(h.sale().over);
    }
}

/// The numbers a test draws, always the same for one seed.
struct Draw(u64);

impl Draw {
    fn below(&mut self, end: u64) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0 % end
    }
}

/// All that there is to know at once, as each question takes a while.
#[contract_type]
pub struct Books {
    pub alice: i128,
    pub bob: i128,
    pub carol: i128,
    pub held: i128,
    pub sealed: i128,
    pub sale: Sale,
}

impl House {
    fn books(&self) -> Books {
        let books = self.run("operator", || {
            let has = |name| token().get_balance_of(&who(name)) / ONE;
            let is_sealed = |name: &&str| house().bid_of(ID, &who(name)).is_some();
            let [alice, bob, carol] = BIDDERS.map(has);
            Books {
                alice,
                bob,
                carol,
                held: has("auction"),
                sealed: BIDDERS.iter().filter(|name| is_sealed(name)).count() as i128,
                sale: house().sale(ID).unwrap(),
            }
        });
        books.assert_return_as()
    }
}

/// Whatever is called, in whatever order: what is held is one top price for each bid still sealed, one for the
/// best and what was kept, and what leaves goes to its bidder or to the seller.
#[test]
fn the_money_always_adds_up() {
    // More of them, to look longer: MONEY_SEEDS=500 cargo test -p auction money
    let seeds = std::env::var("MONEY_SEEDS").map_or(3, |seeds| seeds.parse().unwrap());
    let (mut sold, mut some_lost) = (0, false);
    for seed in 1..=seeds as u64 {
        let h = House::with(100 * ONE, SETTLED);
        let mut draw = Draw(0x9E37_79B9_7F4A_7C15 ^ seed);
        let amounts = BIDDERS.map(|_| draw.below(4) as i128 * 100 + 100);
        let (mut now, mut paid, mut had) = (1, 0, [FUND; 3]);
        let mut gone = Vec::new();
        let mut payments = 0;
        for turn in 0..25 {
            let i = draw.below(3) as usize;
            let (name, amount) = (BIDDERS[i], amounts[i]);
            let call = match draw.below(10) {
                0..=2 => h.bid(name, amount),
                3 => h.open(name, amount + 1),
                4..=5 => h.open(name, amount),
                6 => h.open_all(name, vec![(name, amount)]),
                // Some of them read wrong, and some left out.
                7 => {
                    let mut all: Vec<_> = BIDDERS.into_iter().zip(amounts).collect();
                    all.truncate(1 + i);
                    all[0].1 += (draw.below(3) == 0) as i128;
                    h.open_all("operator", all)
                }
                8 if turn % 10 == 9 => h.run("operator", || {
                    FlybyAppClient::new(&who("auction")).flyby_release(ID)
                }),
                _ => h.run("dave", || house().settle(ID)),
            };
            if call.is_success() {
                let got = seller_got(&call);
                payments += (got > 0) as u32;
                paid += got;
                gone.extend(lost(&call));
            }
            now += 1;
            h.at(now);
            if draw.below(12) == 0 {
                // The session goes away now and then, for a few seconds.
                now += draw.below(6_000);
                h.leap(now);
            }
            let ticked = h.tick();
            if ticked.is_success() {
                let got = seller_got(&ticked);
                payments += (got > 0) as u32;
                paid += got;
            } else {
                // It is not due yet, or gone.
                ticked.assert_abort_as::<TaskError>();
            }
            now += 1 + draw.below(900);
            h.at(now);

            let Books {
                alice,
                bob,
                carol,
                held,
                sealed,
                sale,
            } = h.books();
            let is_open = sale.best.is_some() && !sale.over;
            let kept = if sale.over { 0 } else { sale.kept / ONE };
            assert_eq!(held, TOP * (sealed + is_open as i128) + kept);
            assert_eq!(h.kept_for_seller(), kept);
            assert_eq!(held + alice + bob + carol + paid, 3 * FUND);
            // The seller's price comes in one payment, and is never below the lowest.
            assert!(payments <= 1);
            assert!(!(sale.over && sale.best.is_some()) || paid >= 100);
            let has = [alice, bob, carol];
            // Nobody has less than before, but whoever bid just now.
            let less = |i: usize| had[i] - has[i];
            assert!((0..3).all(|j| less(j) <= 0 || j == i && less(j) == TOP));
            had = has;
        }
        // In the end nothing is left here, with nobody but the buyer having paid.
        if seed % 4 < 3 {
            let mut all: Vec<_> = BIDDERS.into_iter().zip(amounts).collect();
            all[0].1 += (seed % 2) as i128;
            let opened = h.open_all("operator", all);
            if opened.is_success() {
                gone.extend(lost(&opened));
            }
        }
        now += CLOSED + BEAT;
        h.at(now);
        let books = h.books();
        assert_eq!((books.held, books.sealed), (0, 0));
        let best = books.sale.best;
        let has = [books.alice, books.bob, books.carol];
        for (name, has) in BIDDERS.into_iter().zip(has) {
            let price = best.filter(|best| best.bidder == who(name));
            let lost = gone.iter().filter(|(bidder, _)| *bidder == who(name));
            let lost: i128 = lost.map(|(_, kept)| kept).sum();
            assert!(lost == 0 || price.is_none());
            assert_eq!(has, FUND - lost - price.map_or(0, |best| best.amount / ONE));
        }
        sold += best.is_some() as u32;
        some_lost |= gone.iter().any(|&(_, kept)| kept > 0);
    }
    println!("{sold} of {seeds} sold");
    assert!(some_lost, "no bid was lost");
    assert!(sold > seeds / 5, "{sold} sold");
}

#[test]
fn an_auction_without_a_timer_still_ends() {
    let h = House::new();
    h.bid("alice", 300).assert_success();
    h.bid("bob", 200).assert_success();
    // Nobody looks but by hand, every four seconds, and the timer never comes back.
    let mut now = 0;
    while !h.sale().over {
        now += 4_000;
        assert!(now < 90_000, "It never ends");
        h.leap(now);
        let _ = h.open("alice", 300);
        now += 1;
        h.leap(now);
        let _ = h.run("bob", || house().settle(ID));
        now += 1;
        h.leap(now);
    }
    assert_eq!(h.sale().best.unwrap().amount, 300 * ONE);
}

#[test]
fn an_auction_whose_timer_stopped_can_be_ended_by_hand() {
    let h = House::new();
    h.bid("alice", 300).assert_success();
    h.bid("bob", 200).assert_success();
    h.at(TIME);
    h.open("alice", 300).assert_success();
    // Longer than the timer would ever take: it is gone.
    h.leap(9 * TIME);
    h.run("bob", || house().settle(ID)).assert_success();
    h.at(9 * TIME + 1);
    assert!(!h.sale().over);
    h.at(9 * TIME + CLOSED);
    assert!(h.sale().over);
    assert_eq!(h.balances(), [700, 1000, 1000]);
}

/// As in a session that is short of room, which takes calls and runs no timers.
#[test]
fn ending_by_hand_adds_lost_time_only_once() {
    let h = House::new();
    h.bid("alice", 300).assert_success();
    h.bid("bob", 200).assert_success();
    h.leap(TIME + 1_000);
    h.open("alice", 300).assert_success();
    h.leap(CLOSED + 1);
    h.run("bob", || house().settle(ID)).assert_success();
    // Time was lost since the timer last looked, at the start.
    h.leap(CLOSED + OPENING_MS);
    fails(h.run("bob", || house().settle(ID)), AuctionError::WrongTime);
    h.leap(CLOSED + OPENING_MS + 1);
    h.run("bob", || house().settle(ID)).assert_success();
    h.leap(CLOSED + OPENING_MS + 2);
    assert!(h.sale().over);
}

#[test]
fn ending_by_hand_costs_nobody_time_to_bid() {
    // However often a bidder calls while no timer runs.
    for calls in [vec![], vec![4_000], vec![1_000, 2_000, 3_500, 6_000, 9_000]] {
        let h = House::new();
        for at in calls {
            h.leap(at);
            h.run("alice", || house().settle(ID));
        }
        h.leap(TIME - 500);
        h.tick().assert_success();
        h.leap(TIME - 499);
        let left = *h.sale().ends - h.start - (TIME - 500) * 1_000_000;
        assert!(left >= (TIME - 1) * 1_000_000, "{left}");
        h.at(2 * TIME - 1_000);
        h.bid("bob", 500).assert_success();
    }
}

#[test]
fn an_auction_without_bids_sells_nothing() {
    let h = House::new();
    h.at(TIME);
    let ended = h.tick();
    ended.assert_success();
    assert!(result(&ended).is_empty());
    assert!(ended.filter_events::<ExitEvent>(&who("token")).is_empty());
}

#[test]
fn only_the_opener_says_who_reads_the_bids() {
    let h = House::new();
    let reader = || house().reader();
    let read_with = || house().read_with([6; 32], true);
    fails(h.run("alice", read_with), AuctionError::NotAllowed);
    let kept = || {
        let kept = h
            .run("alice", reader)
            .assert_return_as::<Option<::auction::Reader>>();
        kept.unwrap()
    };
    let first = kept();
    assert_eq!(first.key, [5; 32]);
    h.at(2_000);
    h.run("operator", || house().read_with([5; 32], true))
        .assert_success();
    h.at(2_001);
    assert_eq!(*kept().at, h.start + 2_000_000_000);
    // It stops, and what is sealed for it meanwhile can still be read once it is back.
    h.run("operator", || house().read_with([5; 32], false))
        .assert_success();
    h.at(2_002);
    let gone = kept();
    assert_eq!((gone.key, *gone.at), ([5; 32], 0));
    // The key is as old as ever, and only another one is new.
    assert_eq!(gone.since, first.since);
    h.run("operator", || house().read_with([6; 32], true))
        .assert_success();
    h.at(2_003);
    assert_eq!(*kept().since, h.start + 2_002_000_000);
}

#[test]
fn records_from_elsewhere_are_refused() {
    let h = House::new();
    let elsewhere = h.receive(5, StellarAddress::Contract([9; 32]), 10_000, ONE);
    fails(elsewhere, AuctionError::Stranger);
    fails(
        h.receive(5, HOME, 10_000, LEAST - 1),
        AuctionError::BadState,
    );
    for least in [0, -1, LEAST + 1] {
        fails(
            h.receive_from(5, HOME, 10_000, least, LEAST),
            AuctionError::BadState,
        );
    }
    h.receive(5, HOME, 10_000, LEAST).assert_success();
    let tick = || FlybyTickClient::new(&who("auction")).flyby_tick(ID);
    fails(h.run("alice", tick), AuctionError::NotAllowed);
    let forged = || {
        let key = b"record".as_slice().try_into().unwrap();
        let (state, data) = (
            [].as_slice().try_into().unwrap(),
            [].as_slice().try_into().unwrap(),
        );
        FlybyAppClient::new(&who("auction")).flyby_receive(ID + 2, &HOME, key, state, data)
    };
    fails(h.run("alice", forged), AuctionError::NotAllowed);
}
