use std::cell::Cell;

use auction::*;
use flyby_engine::*;
use flyby_token::ERC20Client;
use thruput_sdk::*;

const HOME: StellarAddress = StellarAddress::Contract([7; 32]);
const XLM: StellarAddress = StellarAddress::Contract([8; 32]);
const SELLER: StellarAddress = StellarAddress::Account([2; 32]);
const FUND: i128 = 1000;
const PHASE: u64 = 10_000;
const BEAT: u64 = BEAT_MS as u64;
const BIDDERS: [&str; 3] = ["alice", "bob", "carol"];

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
}

impl House {
    /// Auction 1 opened at 0 ms, and everyone has 1,000.
    fn new() -> Self {
        let env = TestEnvironment::no_cost();
        flyby_port::register_mock_contract(&env).deploy_contract_to(&who("port"));
        flyby_token::register_mock_contract(&env).deploy_contract_to(&who("token"));
        flyby_tasks::register_mock_contract(&env).deploy_contract_to(&who("tasks"));
        auction::register_mock_contract(&env).deploy_contract_to(&who("auction"));
        let mut h = House {
            env,
            start: 0,
            now: Cell::new(0),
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
        })
        .assert_success();
        h.env.advance_block();
        h.run("operator", || port().add_token(&XLM, &who("token")))
            .assert_success();
        h.env.advance_block();
        for (n, name) in BIDDERS.into_iter().enumerate() {
            h.run("operator", move || {
                port().credit(n as u64 + 1, &XLM, &who(name), FUND)
            })
            .assert_success();
            h.env.advance_block();
            h.run(name, || token().adjust_allowance(&who("auction"), FUND))
                .assert_success();
        }
        let now = h
            .run("operator", get_block_timepoint)
            .assert_return_as::<TimePoint>();
        h.start = *now + 1_000_000_000;
        h.at(0);
        h.receive(4, HOME, PHASE as u32).assert_success();
        h.at(1);
        h
    }

    fn run<R: xdr::WriteXDR + 'static>(
        &self,
        caller: &str,
        f: impl FnOnce() -> R + std::panic::UnwindSafe + 'static,
    ) -> TransactResult {
        self.env.transact(|tx| tx.call(&who(caller)).run(f))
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

    fn balance(&self, name: &'static str) -> i128 {
        self.run("operator", move || token().get_balance_of(&who(name)))
            .assert_return_as()
    }

    fn receive(&self, arrival: u64, app: StellarAddress, phase: u32) -> TransactResult {
        self.run("operator", move || {
            let data = [&phase.to_be_bytes()[..], SELLER.to_stellar().as_slice()].concat();
            let (key, state) = (bytes(&[0; 8]), bytes(&[]));
            port().receive(arrival, &who("auction"), &app, key, state, bytes(&data))
        })
    }

    fn bid(&self, name: &'static str, amount: i128, deposit: i128) -> TransactResult {
        self.run(name, move || {
            let seal = seal(ID, &who(name), amount, &salt(name));
            house().bid(ID, seal, deposit)
        })
    }

    fn show(&self, name: &'static str, amount: i128) -> TransactResult {
        self.run(name, move || {
            house().show(ID, amount, salt(name), account(name))
        })
    }

    fn refund(&self, name: &'static str) -> TransactResult {
        self.run(name, || house().refund(ID))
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

#[test]
fn the_highest_bid_buys_and_the_rest_comes_back() {
    let h = House::new();
    h.bid("alice", 300, 500).assert_success();
    h.bid("bob", 400, 400).assert_success();
    h.bid("carol", 700, 800).assert_success();
    h.at(PHASE);
    assert_eq!(h.balance("auction"), 1700);
    h.show("alice", 300).assert_success();
    h.at(PHASE + 1);
    h.show("bob", 400).assert_success();
    h.at(2 * PHASE);
    // Carol never showed hers, so the highest bid shown is Bob's.
    let ended = h.tick();
    ended.assert_success();
    let expected = [
        &400i128.to_be_bytes()[..],
        account("bob").to_stellar().as_slice(),
    ]
    .concat();
    assert_eq!(result(&ended), expected);
    let exits = ended.filter_events::<ExitEvent>(&who("token"));
    assert_eq!(
        (exits[0].payload().to, exits[0].payload().amount),
        (SELLER, 400)
    );
    h.at(2 * PHASE + 1);
    assert_eq!(h.balance("auction"), 1300);
    for name in BIDDERS {
        h.refund(name).assert_success();
    }
    h.at(2 * PHASE + 2);
    assert_eq!(h.balance("auction"), 0);
    assert_eq!(BIDDERS.map(|name| h.balance(name)), [1000, 600, 1000]);
    fails(h.refund("alice"), AuctionError::NoBid);
}

#[test]
fn bids_count_only_in_their_time() {
    let h = House::new();
    fails(h.show("alice", 1), AuctionError::WrongTime);
    h.at(PHASE - 1);
    h.bid("alice", 300, 300).assert_success();
    h.at(PHASE);
    fails(h.bid("bob", 300, 300), AuctionError::WrongTime);
    fails(h.run("bob", || house().settle(ID)), AuctionError::WrongTime);
    fails(h.refund("alice"), AuctionError::NotOver);
    h.at(2 * PHASE);
    fails(h.show("alice", 300), AuctionError::WrongTime);
    h.run("bob", || house().settle(ID)).assert_success();
    h.at(2 * PHASE + 1);
    fails(h.run("bob", || house().settle(ID)), AuctionError::NotHere);
    // The timer comes too late, and does no harm.
    h.tick().assert_success();
    fails(h.bid("bob", 300, 300), AuctionError::NotHere);
}

#[test]
fn only_what_was_sealed_can_be_shown() {
    let h = House::new();
    h.bid("alice", 300, 300).assert_success();
    h.bid("bob", 900, 100).assert_success();
    h.at(1000);
    fails(h.bid("alice", 400, 400), AuctionError::AlreadyBid);
    fails(h.bid("carol", 1, 0), AuctionError::BadAmount);
    h.at(PHASE);
    fails(h.show("alice", 301), AuctionError::WrongSeal);
    fails(h.show("bob", 900), AuctionError::BadAmount);
    fails(h.show("carol", 1), AuctionError::NoBid);
    h.show("alice", 300).assert_success();
    h.at(PHASE + 1);
    fails(h.show("alice", 300), AuctionError::AlreadyShown);
    let best = h.sale().best.unwrap();
    assert_eq!((best.bidder, best.amount), (who("alice"), 300));
}

#[test]
fn a_seal_copied_from_another_bidder_opens_nothing() {
    let h = House::new();
    h.bid("alice", 300, 300).assert_success();
    h.run("bob", || {
        house().bid(ID, seal(ID, &who("alice"), 300, &salt("alice")), 300)
    })
    .assert_success();
    h.at(PHASE);
    let copied = h.run("bob", || {
        house().show(ID, 300, salt("alice"), account("bob"))
    });
    fails(copied, AuctionError::WrongSeal);
}

#[test]
fn two_bids_shown_in_one_block_do_not_both_win() {
    let h = House::new();
    h.bid("alice", 300, 300).assert_success();
    h.bid("bob", 200, 200).assert_success();
    h.at(PHASE);
    h.show("alice", 300).assert_success();
    // The session sends it again in a later block, where it is not the best.
    assert!(!h.show("bob", 200).is_success());
    h.at(PHASE + 1);
    h.show("bob", 200).assert_success();
    h.at(PHASE + 2);
    assert_eq!(h.sale().best.unwrap().amount, 300);
}

#[test]
fn an_auction_called_off_gives_everything_back() {
    let h = House::new();
    h.bid("alice", 300, 500).assert_success();
    h.at(PHASE);
    h.show("alice", 300).assert_success();
    h.at(PHASE + 1);
    let release = || FlybyAppClient::new(&who("auction")).flyby_release(ID);
    fails(h.run("alice", release), AuctionError::NotAllowed);
    let ended = h.run("operator", release);
    ended.assert_success();
    assert!(result(&ended).is_empty());
    h.at(PHASE + 2);
    h.refund("alice").assert_success();
    h.at(PHASE + BEAT);
    assert_eq!(h.balance("alice"), FUND);
    h.tick().assert_success();
}

#[test]
fn an_auction_stands_still_while_the_session_is_away() {
    let h = House::new();
    h.bid("alice", 700, 800).assert_success();
    h.at(6_000);
    // Four seconds of bidding were left, and still are.
    h.leap(3 * PHASE);
    h.tick().assert_success();
    h.at(3 * PHASE + 3_000);
    h.bid("bob", 400, 400).assert_success();
    h.at(4 * PHASE);
    h.show("bob", 400).assert_success();
    // Away again, until long after the end: Alice still gets to show hers.
    h.leap(20 * PHASE);
    let back = h.tick();
    back.assert_success();
    assert!(back.filter_events::<CommitEvent>(&who("port")).is_empty());
    h.at(20 * PHASE + 1_000);
    h.show("alice", 700).assert_success();
    h.at(20 * PHASE + 2_000);
    assert!(!h.sale().over);
    h.at(22 * PHASE);
    assert!(h.sale().over);
    assert_eq!(h.sale().best.unwrap().bidder, who("alice"));
    assert_eq!(h.balance("auction"), 800 - 700 + 400);
}

#[test]
fn bidding_does_not_open_again_once_a_bid_was_shown() {
    let h = House::new();
    h.bid("alice", 300, 300).assert_success();
    h.at(PHASE - 1_000);
    h.tick().assert_success();
    // The timer stalls just as bidding ends. Shown now, Alice's bid would help Bob.
    h.leap(PHASE + 4_000);
    fails(h.show("alice", 300), AuctionError::Away);
    h.tick().assert_success();
    h.at(PHASE + 6_000);
    h.show("alice", 300).assert_success();
    // Later stalls only leave more time to show.
    h.leap(PHASE + 11_000);
    h.tick().assert_success();
    h.at(PHASE + 11_001);
    fails(h.bid("bob", 301, 301), AuctionError::WrongTime);

    let h = House::new();
    h.bid("alice", 300, 300).assert_success();
    h.at(PHASE - 1_000);
    h.tick().assert_success();
    h.leap(PHASE + 1_000);
    h.show("alice", 300).assert_success();
    h.leap(PHASE + 3_000);
    h.tick().assert_success();
    h.at(PHASE + 3_001);
    fails(h.bid("bob", 301, 301), AuctionError::WrongTime);
}

#[test]
fn an_auction_without_a_timer_still_ends() {
    let h = House::new();
    h.bid("alice", 300, 300).assert_success();
    // Nobody looks but by hand, every four seconds, and the timer never comes back.
    let mut now = 0;
    while !h.sale().over {
        now += 4_000;
        assert!(now < 60_000, "It never ends");
        h.leap(now);
        let _ = h.show("alice", 300);
        now += 1;
        h.leap(now);
        let _ = h.run("bob", || house().settle(ID));
        now += 1;
        h.leap(now);
    }
    assert_eq!(h.sale().best.unwrap().amount, 300);
}

#[test]
fn an_auction_whose_timer_stopped_can_be_ended_by_hand() {
    let h = House::new();
    h.bid("alice", 300, 300).assert_success();
    h.at(PHASE);
    h.show("alice", 300).assert_success();
    // Longer than the timer would ever take: it is gone.
    h.leap(9 * PHASE);
    h.run("bob", || house().settle(ID)).assert_success();
    h.at(9 * PHASE + 1);
    assert!(!h.sale().over);
    h.at(11 * PHASE);
    assert!(h.sale().over);
    assert_eq!(h.balance("auction"), 0);
}

#[test]
fn an_auction_without_bids_sells_nothing() {
    let h = House::new();
    h.at(2 * PHASE);
    let ended = h.tick();
    ended.assert_success();
    assert!(result(&ended).is_empty());
    assert!(ended.filter_events::<ExitEvent>(&who("token")).is_empty());
}

#[test]
fn records_from_elsewhere_are_refused() {
    let h = House::new();
    let elsewhere = h.receive(5, StellarAddress::Contract([9; 32]), 10_000);
    fails(elsewhere, AuctionError::Stranger);
    fails(h.receive(5, HOME, u32::MAX), AuctionError::BadState);
    let tick = || FlybyTickClient::new(&who("auction")).flyby_tick(ID);
    fails(h.run("alice", tick), AuctionError::NotAllowed);
}
