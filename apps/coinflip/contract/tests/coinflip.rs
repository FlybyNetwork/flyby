use coinflip::*;
use flyby_engine::*;
use flyby_random::prover::{key, prove, value};
use flyby_token::ERC20Client;
use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;
use thruput_sdk::stats::gas_remaining;
use thruput_sdk::*;

#[path = "../../../../engine/testapp/holds.rs"]
mod holds;
use holds::Holds;

const HOME: StellarAddress = StellarAddress::Contract([7; 32]);
const XLM: StellarAddress = StellarAddress::Contract([8; 32]);
const ONE: i128 = 10_000_000;
const BANK: i128 = 1_000;
const PURSE: i128 = 10_000;
const PLAYERS: [&str; 4] = ["alice", "bob", "carol", "bank"];
/// Deliveries number everything that arrives, so the coin is the fifth.
const ID: u64 = 5;
const SECRET: u64 = 7;

fn who(name: &str) -> ContractAddress {
    ContractAddress::named(name)
}

fn port() -> FlybyPortClient {
    FlybyPortClient::new(&who("port"))
}

fn token() -> ERC20Client {
    ERC20Client::new(&who("token"))
}

fn game() -> CoinflipClient {
    CoinflipClient::new(&who("coinflip"))
}

struct World {
    env: TestEnvironmentHandle,
    start: u64,
    now: Cell<u64>,
    /// The tag of each player's last coin.
    tags: RefCell<BTreeMap<&'static str, u64>>,
    /// How many values each tag was given.
    asked: RefCell<BTreeMap<u64, u64>>,
    said: Holds,
}

impl World {
    /// The coin is here, the bank has 1,000 XLM, and alice, bob and carol have 10,000 each.
    fn new() -> Self {
        let env = TestEnvironment::no_cost();
        flyby_port::register_mock_contract(&env).deploy_contract_to(&who("port"));
        flyby_token::register_mock_contract(&env).deploy_contract_to(&who("token"));
        flyby_random::register_mock_contract(&env).deploy_contract_to(&who("random"));
        if std::env::var("BUILT").is_ok() {
            // What is shipped, for `costs`.
            let built = concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../../../contracts/engine/coinflip.rv32a"
            );
            let contract = load_rv32_contract(built);
            env.setup_create_contract(&contract);
            env.setup_create_deployment(&who("coinflip"), &contract);
        } else {
            coinflip::register_mock_contract(&env).deploy_contract_to(&who("coinflip"));
        }
        let mut w = World {
            env,
            start: 0,
            now: Cell::new(0),
            tags: RefCell::default(),
            asked: RefCell::default(),
            said: Holds::default(),
        };
        w.run("operator", || {
            port().initialize(&who("operator"));
            token().initialize(&who("port"));
            FlybyRandomClient::new(&who("random")).initialize(key(SECRET));
            game().initialize(&Config {
                port: Address::new(who("port")),
                home: HOME,
                random: Address::new(who("random")),
                token: Address::new(who("token")),
            });
        })
        .assert_success();
        w.env.advance_block();
        w.run("operator", || port().add_token(&XLM, &who("token")))
            .assert_success();
        w.env.advance_block();
        for (n, name) in PLAYERS.into_iter().enumerate() {
            let purse = if name == "bank" { BANK } else { PURSE };
            w.run("operator", move || {
                port().credit(n as u64 + 1, &XLM, &who(name), purse * ONE)
            })
            .assert_success();
            w.env.advance_block();
            w.run(name, move || {
                token().adjust_allowance(&who("coinflip"), 1000 * PURSE * ONE)
            })
            .assert_success();
        }
        let now = w
            .run("operator", get_block_timepoint)
            .assert_return_as::<TimePoint>();
        w.start = *now + 1_000_000_000;
        w.wait(0);
        w.receive(ID, HOME, vec![]).assert_success();
        w.wait(1);
        w.run("bank", || game().fund(BANK * ONE)).assert_success();
        w.wait(1);
        w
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

    /// Goes on by this long, to a new block.
    fn wait(&self, ms: u64) {
        self.now.set(self.now.get() + ms);
        self.env
            .advance_block_at(TimePoint::new(self.start + self.now.get() * 1_000_000));
    }

    fn receive(&self, arrival: u64, app: StellarAddress, state: Vec<u8>) -> TransactResult {
        self.run("operator", move || {
            let key = b"coin".as_slice().try_into().unwrap();
            let state = state.as_slice().try_into().unwrap();
            let data = [].as_slice().try_into().unwrap();
            port().receive(arrival, &who("coinflip"), &app, key, state, data)
        })
    }

    /// In whole XLM.
    fn balance(&self, name: &'static str) -> i128 {
        let held: i128 = self
            .run("operator", move || token().get_balance_of(&who(name)))
            .assert_return_as();
        assert_eq!(held % ONE, 0);
        held / ONE
    }

    /// What the coin says it has for each, in whole XLM.
    fn kept(&self) -> [i128; 3] {
        ["alice", "bob", "carol"]
            .map(|name| self.said.of(who("token"), who("coinflip"), who(name)) / ONE)
    }

    fn balances(&self) -> [i128; 3] {
        ["alice", "bob", "carol"].map(|name| self.balance(name))
    }

    fn bank(&self) -> i128 {
        let bank: i128 = self.run("operator", || game().bank()).assert_return_as();
        bank / ONE
    }

    fn count(&self) -> Count {
        self.run("operator", || game().count())
            .assert_return_as::<Option<Count>>()
            .unwrap()
    }

    fn look(&self, name: &'static str) -> Look {
        self.run("operator", move || {
            game().look(&who(name), vec![5 * ONE, 10 * ONE])
        })
        .assert_return_as()
    }

    fn flip(&self, name: &'static str, heads: bool, stake: i128, waits: bool) -> TransactResult {
        let result = self.run(name, move || {
            game().flip(heads, stake * ONE, seed(name), waits)
        });
        self.wait(1);
        let flip = self.look(name).flip;
        if let Some(flip) = flip.filter(|flip| flip.player.address == who(name)) {
            self.tags.borrow_mut().insert(name, flip.tag);
        }
        result
    }

    fn leave(&self, name: &'static str, heads: bool, stake: i128) -> TransactResult {
        let result = self.run(name, move || game().leave(heads, stake * ONE));
        self.wait(1);
        result
    }

    /// Two flips in one block, neither of which sees the other.
    fn both_wait(&self, stake: i128) {
        for (name, heads) in [("alice", true), ("bob", false)] {
            let wait = move || game().flip(heads, stake * ONE, seed(name), true);
            self.run(name, wait).assert_success();
        }
        self.wait(1);
    }

    fn meet(&self, stake: i128) -> TransactResult {
        let result = self.run("carol", move || game().meet(stake * ONE));
        self.wait(1);
        result
    }

    fn give_back(&self, name: &'static str) -> TransactResult {
        let result = self.run("carol", move || game().give_back(&who(name)));
        self.wait(1);
        result
    }

    /// The operator's answer to what was asked for this player's coin, and whether it shows heads.
    fn answer(&self, name: &'static str, rival: Option<&'static str>) -> (TransactResult, bool) {
        let last = self.tags.borrow().get(name).copied();
        self.answer_to(name, rival, last.unwrap_or_else(|| tag(&who(name))))
    }

    fn answer_to(
        &self,
        name: &'static str,
        rival: Option<&'static str>,
        tag: u64,
    ) -> (TransactResult, bool) {
        let count = {
            let mut asked = self.asked.borrow_mut();
            *asked.entry(tag).and_modify(|n| *n += 1).or_insert(1)
        };
        let (proof, heads) = self
            .run("operator", move || {
                let proof = proof(name, rival, tag, count);
                (proof, is_heads(&value(&proof)))
            })
            .assert_return_as::<(Proof, bool)>();
        let landed = self.run("operator", move || {
            FlybyRandomClient::new(&who("random")).fulfil(&who("coinflip"), tag, &proof)
        });
        self.wait(1);
        (landed, heads)
    }

    fn link(&self, before: [u8; 32], flip: Flip, value: [u8; 32]) -> [u8; 32] {
        self.run("operator", move || link(&before, &flip, &value))
            .assert_return_as()
    }

    fn land(&self, name: &'static str) -> bool {
        let (landed, heads) = self.answer(name, None);
        landed.assert_success();
        heads
    }
}

fn seed(name: &str) -> [u8; 32] {
    [name.as_bytes()[0]; 32]
}

/// What the operator with this key answers to the player's request, inside a transaction.
fn proof(name: &str, rival: Option<&str>, tag: u64, count: u64) -> Proof {
    let mine = seed(name);
    let seed = rival.map_or(mine, |rival| both(&seed(rival), &mine));
    prove(SECRET, &who("coinflip"), tag, count, &seed)
}

fn fails(result: TransactResult, with: CoinflipError) {
    assert_eq!(result.assert_abort_as::<CoinflipError>(), with);
}

#[test]
fn the_bank_takes_the_other_side_at_once() {
    let w = World::new();
    w.flip("alice", true, 10, false).assert_success();
    assert_eq!((w.balance("alice"), w.bank()), (PURSE - 10, BANK - 10));
    assert_eq!(w.balance("coinflip"), BANK + 10);
    let flip = w.look("alice").flip.unwrap();
    assert_eq!((flip.stake, flip.heads, flip.rival), (10 * ONE, true, None));
    let won = if w.land("alice") { 10 } else { -10 };
    assert_eq!((w.balance("alice"), w.bank()), (PURSE + won, BANK - won));
    assert_eq!(w.look("alice").flip, None);
    let count = w.count();
    assert_eq!((count.flips, count.staked), (1, 20 * ONE));
}

#[test]
fn either_side_wins_about_as_often() {
    let w = World::new();
    let (mut heads, mut won) = (0, 0);
    for n in 0..60 {
        w.flip("alice", n % 3 == 0, 1, false).assert_success();
        let is_heads = w.land("alice");
        heads += u64::from(is_heads);
        won += if is_heads == (n % 3 == 0) { 1 } else { -1 };
        assert_eq!((w.balance("alice"), w.bank()), (PURSE + won, BANK - won));
    }
    assert!((20..=40).contains(&heads), "{heads}");
    assert_eq!((w.count().flips, w.count().heads), (60, heads));
}

#[test]
fn half_of_all_values_are_heads() {
    let heads = (0..=255).filter(|first| is_heads(&[*first; 32])).count();
    assert_eq!(heads, 128);
    assert!(is_heads(&[0; 32]) && !is_heads(&[255; 32]));
}

#[test]
fn somebody_who_waits_comes_before_the_bank() {
    let w = World::new();
    w.flip("bob", false, 10, true).assert_success();
    assert_eq!((w.balance("bob"), w.bank()), (PURSE - 10, BANK));
    let seat = w.look("alice").seats[0];
    assert_eq!((seat.player, seat.heads), (who("bob"), false));
    // Another stake, and the same side, are no match.
    w.flip("carol", true, 5, false).assert_success();
    w.land("carol");
    w.flip("carol", false, 10, false).assert_success();
    w.land("carol");
    let bank = w.bank();
    w.flip("alice", true, 10, false).assert_success();
    assert!(w.look("alice").seats.is_empty());
    let flip = w.look("alice").flip.unwrap();
    assert_eq!(flip.rival.unwrap().address, who("bob"));
    let (landed, heads) = w.answer("alice", Some("bob"));
    landed.assert_success();
    let won = if heads { 10 } else { -10 };
    assert_eq!(w.balance("alice"), PURSE + won);
    assert_eq!(w.balance("bob"), PURSE - won);
    assert_eq!(w.bank(), bank);
}

#[test]
fn whoever_waits_can_leave_and_nobody_can_for_them() {
    let w = World::new();
    w.flip("bob", false, 10, true).assert_success();
    fails(w.leave("alice", false, 10), CoinflipError::NobodyWaits);
    fails(w.leave("bob", true, 10), CoinflipError::NobodyWaits);
    fails(w.leave("bob", false, 5), CoinflipError::NobodyWaits);
    fails(w.flip("alice", false, 10, true), CoinflipError::SeatTaken);
    w.leave("bob", false, 10).assert_success();
    fails(w.leave("bob", false, 10), CoinflipError::NobodyWaits);
    assert_eq!(w.balances(), [PURSE; 3]);
    assert_eq!(w.balance("coinflip"), BANK);
}

#[test]
fn nobody_flips_against_themselves() {
    let w = World::new();
    w.flip("bob", false, 10, true).assert_success();
    w.flip("bob", true, 10, false).assert_success();
    assert_eq!(w.look("bob").flip.unwrap().rival, None);
    assert_eq!(w.look("bob").seats.len(), 1);
}

#[test]
fn a_player_has_one_coin_in_the_air() {
    let w = World::new();
    w.flip("alice", true, 10, false).assert_success();
    fails(w.flip("alice", true, 10, false), CoinflipError::InTheAir);
    assert_eq!(w.balance("alice"), PURSE - 10);
    w.land("alice");
    w.flip("alice", true, 10, false).assert_success();
}

#[test]
fn a_stake_is_one_xlm_at_least_and_a_tenth_of_the_bank_at_most() {
    let w = World::new();
    for stake in [0, 1, LEAST - 1, -LEAST, i128::MIN, i128::MAX] {
        for waits in [true, false] {
            let flip = move || game().flip(true, stake, [0; 32], waits);
            assert!(!w.run("alice", flip).is_success());
        }
    }
    assert_eq!(w.look("alice").most, BANK / 10 * ONE);
    fails(
        w.flip("alice", true, BANK / 10 + 1, false),
        CoinflipError::BankTooSmall,
    );
    w.flip("alice", true, BANK / 10, false).assert_success();
    // Somebody may still wait for a person with more.
    w.flip("bob", true, BANK, true).assert_success();
    // Nobody stakes what they do not have.
    assert!(!w.flip("carol", true, PURSE + 1, true).is_success());
}

#[test]
fn a_coin_that_never_lands_gives_everything_back() {
    let w = World::new();
    w.flip("bob", false, 10, true).assert_success();
    w.flip("alice", true, 10, false).assert_success();
    w.flip("carol", true, 7, false).assert_success();
    // Two blocks have gone by since Alice's.
    w.wait(LOST_MS - 3);
    fails(w.give_back("alice"), CoinflipError::NotLost);
    w.give_back("alice").assert_success();
    fails(w.give_back("alice"), CoinflipError::NotLost);
    assert_eq!(w.balances(), [PURSE, PURSE, PURSE - 7]);
    // A value that was held back for that long lands nothing, and gives the stake back.
    w.land("carol");
    assert_eq!((w.balances(), w.bank()), ([PURSE; 3], BANK));
    // One for a coin that is gone does nothing.
    let late = w.answer("alice", Some("bob"));
    late.0.assert_success();
    assert_eq!((w.balances(), w.bank()), ([PURSE; 3], BANK));
    assert_eq!(w.count().flips, 0);
}

#[test]
fn who_waited_sees_their_coin_until_it_is_over() {
    let w = World::new();
    w.flip("bob", false, 10, true).assert_success();
    assert_eq!(w.look("bob").flip, None);
    w.flip("alice", true, 10, false).assert_success();
    let flip = w.look("alice").flip;
    assert!(flip.is_some());
    assert_eq!((w.look("bob").flip, w.look("carol").flip), (flip, None));
    // Of two, the later one. That the earlier one lands does not hide it.
    w.flip("bob", false, 5, true).assert_success();
    w.flip("carol", true, 5, false).assert_success();
    w.answer("alice", Some("bob")).0.assert_success();
    assert_eq!(w.look("bob").flip, w.look("carol").flip);
    assert!(w.look("bob").flip.is_some());
    w.answer("carol", Some("bob")).0.assert_success();
    assert_eq!(w.look("bob").flip, None);
}

#[test]
fn two_who_came_in_one_block_are_matched_by_anyone() {
    let w = World::new();
    fails(w.meet(10), CoinflipError::NobodyWaits);
    w.both_wait(10);
    assert_eq!(w.look("carol").seats.len(), 2);
    w.meet(10).assert_success();
    assert!(w.look("carol").seats.is_empty());
    let flip = w.look("alice").flip.unwrap();
    assert_eq!((w.look("bob").flip, flip.heads), (Some(flip), true));
    assert_eq!(w.kept(), [10, 10, 0]);
    fails(w.meet(10), CoinflipError::NobodyWaits);
    let (landed, heads) = w.answer("alice", Some("bob"));
    landed.assert_success();
    let won = if heads { 10 } else { -10 };
    assert_eq!(w.balances(), [PURSE + won, PURSE - won, PURSE]);
    assert_eq!((w.balance("coinflip"), w.kept()), (BANK, [0; 3]));
}

#[test]
fn whoever_has_a_coin_in_the_air_does_not_toss_another() {
    let w = World::new();
    w.both_wait(10);
    w.flip("alice", true, 5, false).assert_success();
    w.meet(10).assert_success();
    let flip = w.look("bob").flip.unwrap();
    assert_eq!((flip.player.address, flip.heads), (who("bob"), false));
    let (landed, heads) = w.answer("bob", Some("alice"));
    landed.assert_success();
    let won = if heads { 10 } else { -10 };
    assert_eq!(w.balance("bob"), PURSE - won);
    w.land("alice");
    w.both_wait(10);
    for name in ["alice", "bob"] {
        w.flip(name, true, 5, false).assert_success();
    }
    fails(w.meet(10), CoinflipError::InTheAir);
    // On both sides at once it is one person.
    w.flip("carol", true, 1, true).assert_success();
    w.flip("carol", false, 1, true).assert_success();
    fails(w.meet(1), CoinflipError::NobodyWaits);
}

#[test]
fn a_number_that_never_comes_keeps_nobody_from_the_next_coin() {
    let w = World::new();
    w.flip("alice", true, 10, false).assert_success();
    let first = w.look("alice").flip.unwrap().tag;
    w.wait(LOST_MS);
    w.give_back("alice").assert_success();
    w.flip("alice", true, 10, false).assert_success();
    let second = w.look("alice").flip.unwrap();
    assert_ne!(first, second.tag);
    // The first number comes after all, and moves nothing.
    w.answer_to("alice", None, first).0.assert_success();
    assert_eq!(w.look("alice").flip, Some(second));
    assert_eq!(w.balance("alice"), PURSE - 10);
    let won = if w.land("alice") { 10 } else { -10 };
    assert_eq!(w.balance("alice"), PURSE + won);
    // One that lands keeps its tag for the next.
    w.flip("alice", true, 10, false).assert_success();
    assert_eq!(w.look("alice").flip.unwrap().tag, second.tag);
    // Nor does it keep two who wait from being matched.
    w.wait(LOST_MS);
    w.give_back("alice").assert_success();
    w.both_wait(5);
    w.meet(5).assert_success();
    assert_eq!(w.look("bob").flip.unwrap().player.address, who("alice"));
}

#[test]
fn only_the_random_contract_lands_a_coin() {
    let w = World::new();
    w.flip("alice", true, 10, false).assert_success();
    for caller in ["alice", "operator"] {
        let land = || {
            FlybyRandomAppClient::new(&who("coinflip")).flyby_random(tag(&who("alice")), [0; 32])
        };
        fails(w.run(caller, land), CoinflipError::NotAllowed);
    }
}

#[test]
fn stellar_gets_the_count_once_a_minute_and_at_the_end() {
    let w = World::new();
    let commits = |landed: &TransactResult| landed.filter_events::<CommitEvent>(&who("port")).len();
    for (wait, sent) in [(0, 1), (SAVE_MS - 4, 0), (0, 1), (1, 0)] {
        w.wait(wait);
        w.flip("alice", true, 1, false).assert_success();
        let (landed, _) = w.answer("alice", None);
        assert_eq!(commits(&landed), sent, "{wait}");
    }
    // What came after the last time goes when it is asked for, once.
    let save = |sent: usize| {
        let saved = w.run("carol", || game().save());
        saved.assert_success();
        assert_eq!(commits(&saved), sent);
        w.wait(1);
    };
    save(0);
    w.wait(SAVE_MS);
    save(1);
    w.wait(SAVE_MS);
    save(0);
    w.flip("bob", false, 10, true).assert_success();
    w.flip("alice", true, 1, false).assert_success();
    let release = || FlybyAppClient::new(&who("coinflip")).flyby_release(ID);
    fails(w.run("alice", release), CoinflipError::NotAllowed);
    assert_eq!(commits(&w.run("operator", release)), 1);
    w.wait(1);
    fails(w.flip("carol", true, 1, false), CoinflipError::NotHere);
    fails(w.run("operator", release), CoinflipError::NotHere);
    // Everybody still gets their money.
    w.land("alice");
    w.leave("bob", false, 10).assert_success();
    assert_eq!(w.balance("bob"), PURSE);
    assert_eq!(w.balance("coinflip"), w.bank());
    assert_eq!(w.count().flips, 4);
}

#[test]
fn the_bank_takes_only_what_is_given_to_it() {
    let w = World::new();
    for amount in [0, -ONE] {
        let fund = w.run("alice", move || game().fund(amount));
        fails(fund, CoinflipError::BadStake);
    }
    w.run("alice", || game().fund(50 * ONE)).assert_success();
    w.wait(1);
    assert_eq!((w.bank(), w.balance("alice")), (BANK + 50, PURSE - 50));
}

#[test]
fn only_the_port_brings_the_coin() {
    let w = World::new();
    let receive = w.run("operator", || {
        let empty = [].as_slice();
        let key = b"coin".as_slice().try_into().unwrap();
        let (state, data) = (empty.try_into().unwrap(), empty.try_into().unwrap());
        FlybyAppClient::new(&who("coinflip")).flyby_receive(ID + 1, &HOME, key, state, data)
    });
    fails(receive, CoinflipError::NotAllowed);
}

#[test]
fn a_coin_that_lands_as_the_count_goes_home_is_not_left_out() {
    let w = World::new();
    // The first one's count goes to Stellar at once, and the next one's a minute later.
    w.flip("alice", true, 10, false).assert_success();
    w.land("alice");
    w.flip("alice", true, 10, false).assert_success();
    let proof = w
        .run("operator", || proof("alice", None, tag(&who("alice")), 2))
        .assert_return_as::<Proof>();
    // In one block, so only one of the two can count.
    let landed = w.run("operator", move || {
        FlybyRandomClient::new(&who("random")).fulfil(&who("coinflip"), tag(&who("alice")), &proof)
    });
    landed.assert_success();
    let release = || FlybyAppClient::new(&who("coinflip")).flyby_release(ID);
    assert!(!w.run("operator", release).is_success());
    w.wait(1);
    assert_eq!(w.count().flips, 2);
    w.run("operator", release).assert_success();
}

#[test]
fn the_bank_takes_no_more_in_one_block_than_it_has() {
    const STAKE: i128 = BANK / 10;
    let w = World::new();
    let names = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l"];
    for (n, name) in names.into_iter().enumerate() {
        w.run("operator", move || {
            port().credit(ID + 1 + n as u64, &XLM, &who(name), STAKE * ONE)
        })
        .assert_success();
        w.wait(1);
        w.run(name, || {
            token().adjust_allowance(&who("coinflip"), STAKE * ONE)
        })
        .assert_success();
    }
    w.wait(1);
    // Each of them sees the whole bank.
    let flip = |name| {
        w.run(name, move || {
            game().flip(true, STAKE * ONE, seed(name), false)
        })
    };
    let taken = names
        .map(flip)
        .iter()
        .filter(|flip| flip.is_success())
        .count();
    w.wait(1);
    assert_eq!((taken, w.bank(), w.balance("coinflip")), (10, 0, 2 * BANK));
}

#[test]
fn a_coin_goes_on_from_the_count_that_stellar_has() {
    let w = World::new();
    fails(w.receive(ID + 1, HOME, vec![]), CoinflipError::NotHere);
    w.wait(1);
    w.run("operator", || {
        FlybyAppClient::new(&who("coinflip")).flyby_release(ID)
    })
    .assert_success();
    w.wait(1);
    let elsewhere = StellarAddress::Contract([9; 32]);
    fails(
        w.receive(ID + 1, elsewhere, vec![]),
        CoinflipError::Stranger,
    );
    fails(w.receive(ID + 1, HOME, vec![1; 5]), CoinflipError::NotHere);
    let mut state = [9u64.to_be_bytes(), 4u64.to_be_bytes()].concat();
    state.extend((6 * ONE).to_be_bytes());
    fails(
        w.receive(ID + 1, HOME, state.clone()),
        CoinflipError::NotHere,
    );
    state.extend([3; 32]);
    w.receive(ID + 1, HOME, state).assert_success();
    w.wait(1);
    let count = w.count();
    assert_eq!((count.flips, count.heads, count.staked), (9, 4, 6 * ONE));
    assert_eq!(count.hash, [3; 32]);
}

/// `link` in src/flipper.ts has to come to the same.
#[test]
fn the_hash_of_a_flip_is_the_one_that_the_page_makes() {
    let w = World::new();
    let person = |n| Player {
        address: ContractAddress::from([n; 32]),
        seed: [n + 1; 32],
    };
    let flip = Flip {
        player: person(1),
        rival: Some(person(3)),
        stake: 25 * ONE,
        heads: true,
        at: TimePoint::new(5),
        tag: 6,
    };
    let hash = |flip| {
        let bytes = w.link([7; 32], flip, [8; 32]);
        bytes.map(|byte| format!("{byte:02x}")).concat()
    };
    assert_eq!(
        hash(flip),
        "3e630eda686b808432a17c4cee950cde84e0e1b2cfacaa5b6a3265b19b15c16a"
    );
    let banked = Flip {
        rival: None,
        heads: false,
        ..flip
    };
    assert_eq!(
        hash(banked),
        "26a4c09b8d22f1e0d631926bfdb4e1cb21770b48f4a10de03091b7442c0535be"
    );
}

/// Steps that look random and are the same each time.
struct Draw(u64);

impl Draw {
    fn below(&mut self, most: u64) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 8) % most
    }
}

/// A coin in the air, as the test below remembers it.
#[derive(Clone, Copy)]
struct Tossed {
    rival: Option<usize>,
    stake: i128,
    heads: bool,
    at: u64,
}

/// What is held is what is owed, at every step and also for coins that never land. And whoever has the events comes to the
/// hash of all that did.
#[test]
fn the_money_always_adds_up() {
    let seeds = std::env::var("MONEY_SEEDS").map_or(3, |n| n.parse().unwrap());
    let names = ["alice", "bob", "carol"];
    for from in 1..=seeds {
        let w = World::new();
        let mut draw = Draw(from * 0x9E37_79B9);
        let mut purses = [PURSE; 3];
        let mut bank = BANK;
        let mut seats = BTreeMap::<(i128, bool), usize>::new();
        let mut air = BTreeMap::<usize, Tossed>::new();
        let (mut hash, mut number) = ([0; 32], 0);
        for _ in 0..40 {
            let me = draw.below(3) as usize;
            let heads = draw.below(2) == 0;
            let stake = [1, 5, 99][draw.below(3) as usize];
            let is_lost = |tossed: &Tossed| w.now.get() - tossed.at >= LOST_MS;
            match draw.below(10) {
                0..4 => {
                    let waits = draw.below(2) == 0;
                    let rival = seats
                        .get(&(stake, !heads))
                        .copied()
                        .filter(|rival| *rival != me);
                    let fits = match rival {
                        Some(_) => true,
                        None if waits => !seats.contains_key(&(stake, heads)),
                        None => stake * 10 <= bank,
                    };
                    let at = w.now.get();
                    let done = w.flip(names[me], heads, stake, waits).is_success();
                    assert_eq!(done, fits && !air.contains_key(&me));
                    if !done {
                        continue;
                    }
                    purses[me] -= stake;
                    match rival {
                        None if waits => {
                            seats.insert((stake, heads), me);
                            continue;
                        }
                        None => bank -= stake,
                        Some(_) => {
                            seats.remove(&(stake, !heads));
                        }
                    }
                    let tossed = Tossed {
                        rival,
                        stake,
                        heads,
                        at,
                    };
                    air.insert(me, tossed);
                }
                what @ 4..8 => {
                    let Some(tossed) = air.get(&me).copied() else {
                        continue;
                    };
                    let lost = is_lost(&tossed);
                    if what == 7 {
                        assert_eq!(w.give_back(names[me]).is_success(), lost);
                        if !lost {
                            continue;
                        }
                    }
                    air.remove(&me);
                    // Also one that comes after the stakes went back.
                    let (landed, up) = w.answer(names[me], tossed.rival.map(|rival| names[rival]));
                    landed.assert_success();
                    let counted = landed.filter_events::<CountEvent>(&who("coinflip"));
                    assert_eq!(counted.len(), usize::from(!lost));
                    for one in counted.iter().map(|one| one.payload()) {
                        number += 1;
                        assert_eq!((one.number, one.before), (number, hash));
                        assert_eq!(is_heads(&one.value), up);
                        hash = w.link(hash, one.flip, one.value);
                    }
                    assert_eq!((w.count().flips, w.count().hash), (number, hash));
                    let share = match lost {
                        true => tossed.stake,
                        false if up == tossed.heads => 2 * tossed.stake,
                        false => 0,
                    };
                    purses[me] += share;
                    let rest = 2 * tossed.stake - share;
                    match tossed.rival {
                        Some(rival) => purses[rival] += rest,
                        None => bank += rest,
                    }
                }
                8 => {
                    let done = w.leave(names[me], heads, stake).is_success();
                    assert_eq!(done, seats.get(&(stake, heads)) == Some(&me));
                    if done {
                        seats.remove(&(stake, heads));
                        purses[me] += stake;
                    }
                }
                _ => w.wait(LOST_MS / 2),
            }
            assert_eq!((w.balances(), w.bank()), (purses, bank));
            let waiting: i128 = seats.keys().map(|(stake, _)| stake).sum();
            let flying: i128 = air.values().map(|tossed| 2 * tossed.stake).sum();
            assert_eq!(w.balance("coinflip"), bank + waiting + flying);
            let mut stakes = [0; 3];
            for ((stake, _), who) in &seats {
                stakes[*who] += stake;
            }
            for (who, tossed) in &air {
                stakes[*who] += tossed.stake;
                if let Some(rival) = tossed.rival {
                    stakes[rival] += tossed.stake;
                }
            }
            assert_eq!(w.kept(), stakes);
        }
    }
}

/// `BUILT=1 cargo test -p coinflip costs -- --ignored --nocapture` measures what was built last.
#[test]
#[ignore = "a measurement"]
fn costs() {
    let w = World::new();
    let measure = |what: &str, by: &str, call: Box<dyn FnOnce() + std::panic::UnwindSafe>| {
        let ran = w.run(by, move || {
            let before = gas_remaining();
            call();
            before - gas_remaining()
        });
        println!("{what}: {} gas", ran.assert_return_as::<u64>());
        w.wait(1);
    };
    let flip = |name: &'static str, heads, waits| {
        Box::new(move || game().flip(heads, 10 * ONE, seed(name), waits))
    };
    let land = |count, rival| {
        let proof = w
            .run("operator", move || {
                proof("alice", rival, tag(&who("alice")), count)
            })
            .assert_return_as::<Proof>();
        Box::new(move || {
            let alice = tag(&who("alice"));
            FlybyRandomClient::new(&who("random")).fulfil(&who("coinflip"), alice, &proof)
        })
    };
    measure(
        "a flip against the bank",
        "alice",
        flip("alice", true, false),
    );
    let first = land(1, None);
    measure("landing it, with its proof and a commit", "operator", first);
    measure("another flip", "alice", flip("alice", true, false));
    measure("landing that", "operator", land(2, None));
    measure("waiting", "bob", flip("bob", false, true));
    measure("a flip against bob", "alice", flip("alice", true, false));
    let pair = land(3, Some("bob"));
    measure("landing that", "operator", pair);
}
