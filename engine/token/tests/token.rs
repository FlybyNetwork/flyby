use flyby_engine::*;
use flyby_token::{ERC20Client, ERC20Error};
use std::collections::BTreeMap;
use thruput_erc20_if::{
    AllowanceChangeEvent, AllowanceDeleteEvent, BurnEvent, MintEvent, TransferEvent,
};
use thruput_sdk::*;

const A: StellarAddress = StellarAddress::Account([1; 32]);
const B: StellarAddress = StellarAddress::Account([2; 32]);
/// The same 32 bytes as `A`, and another address.
const C: StellarAddress = StellarAddress::Contract([1; 32]);
const MAX: i128 = i128::MAX;

fn who(name: &str) -> ContractAddress {
    ContractAddress::named(name)
}

fn token() -> ERC20Client {
    ERC20Client::new(&who("token"))
}

struct Bank(TestEnvironmentHandle);

impl Bank {
    fn empty() -> Self {
        let env = TestEnvironment::no_cost();
        flyby_token::register_mock_contract(&env).deploy_contract_to(&who("token"));
        Bank(env)
    }

    /// The port mints, and each of these has so much.
    fn new(purses: &[(&'static str, i128)]) -> Self {
        let b = Self::empty();
        b.start("port").assert_success();
        b.next_block();
        for (name, amount) in purses {
            b.mint(name, *amount).assert_success();
            b.next_block();
        }
        b
    }

    /// Runs `f` as `caller` in the current block.
    fn run<R: xdr::WriteXDR + 'static>(
        &self,
        caller: &str,
        f: impl FnOnce() -> R + std::panic::UnwindSafe + 'static,
    ) -> TransactResult {
        self.0.transact(|tx| tx.call(&who(caller)).run(f))
    }

    fn next_block(&self) {
        self.0.advance_block();
    }

    fn start(&self, minter: &'static str) -> TransactResult {
        self.run(minter, move || token().initialize(&who(minter)))
    }

    fn mint(&self, to: &'static str, amount: i128) -> TransactResult {
        self.run("port", move || token().mint(&who(to), amount))
    }

    fn transfer(&self, from: &str, to: &'static str, amount: i128) -> TransactResult {
        self.run(from, move || token().transfer(&who(to), amount))
    }

    /// `spender` moves what is the owner's.
    fn pull(
        &self,
        spender: &str,
        owner: &'static str,
        to: &'static str,
        amount: i128,
    ) -> TransactResult {
        self.run(spender, move || {
            token().transfer_from(&who(owner), &who(to), amount)
        })
    }

    fn allow(&self, owner: &str, spender: &'static str, difference: i128) -> TransactResult {
        self.run(owner, move || {
            token().adjust_allowance(&who(spender), difference)
        })
    }

    fn disallow(&self, owner: &str, spender: &'static str) -> TransactResult {
        self.run(owner, move || token().delete_allowance(&who(spender)))
    }

    fn exit(&self, player: &str, to: StellarAddress, amount: i128) -> TransactResult {
        self.run(player, move || {
            FlybyTokenClient::new(&who("token")).exit(&to, amount)
        })
    }

    fn balance(&self, name: &'static str) -> i128 {
        self.run("anyone", move || token().get_balance_of(&who(name)))
            .assert_return_as()
    }

    fn supply(&self) -> i128 {
        self.run("anyone", || token().total_supply())
            .assert_return_as()
    }

    fn allowance(&self, owner: &'static str, spender: &'static str) -> i128 {
        self.run("anyone", move || {
            token().allowance(&who(owner), &who(spender))
        })
        .assert_return_as()
    }

    /// What each of these has, and that nobody else has any.
    #[track_caller]
    fn has(&self, purses: &[(&'static str, i128)]) {
        for (name, amount) in purses {
            assert_eq!(self.balance(name), *amount, "{name}");
        }
        assert_eq!(self.supply(), purses.iter().map(|(_, amount)| amount).sum());
    }
}

#[track_caller]
fn fails(result: TransactResult, error: ERC20Error) {
    assert_eq!(result.assert_abort_as::<ERC20Error>(), error);
}

/// It ran on what the block before had left, and with what came first in this one it does not add up.
#[track_caller]
fn too_late(result: TransactResult) {
    result.assert_commit_failed_nondeterministically();
}

/// The one exit in here: who, where to, how much, and all of theirs that ever went there.
#[track_caller]
fn exited(result: &TransactResult) -> (ContractAddress, StellarAddress, i128, i128) {
    result.assert_success();
    let exits = result.filter_events::<ExitEvent>(&who("token"));
    let burns = result.filter_events::<BurnEvent>(&who("token"));
    assert_eq!((exits.len(), burns.len()), (1, 1));
    let player = ContractAddress::new(exits[0].topic(1).unwrap().as_ref().try_into().unwrap());
    assert_eq!(burns[0].topic(1).unwrap().as_ref(), player.as_slice());
    let e = exits[0].payload();
    assert_eq!(burns[0].payload().amount, e.amount);
    (player, e.to, e.amount, e.total)
}

#[test]
fn a_token_has_one_minter() {
    let b = Bank::empty();
    assert!(!b.mint("alice", 1).is_success(), "minted by nobody");
    b.start("port").assert_success();
    too_late(b.start("port"));
    too_late(b.start("mallory"));
    b.next_block();
    fails(b.start("mallory"), ERC20Error::AlreadyInitialized);
    fails(b.start("port"), ERC20Error::AlreadyInitialized);
    for caller in ["mallory", "alice"] {
        let mint = || token().mint(&who("alice"), 1);
        fails(b.run(caller, mint), ERC20Error::MustBeContractOwner);
    }
    b.mint("alice", 1).assert_success();
    b.next_block();
    b.has(&[("alice", 1)]);
}

#[test]
fn there_is_as_much_as_was_minted() {
    let b = Bank::new(&[]);
    fails(b.mint("alice", -1), ERC20Error::TooLarge);
    fails(b.mint("alice", i128::MIN), ERC20Error::TooLarge);
    b.mint("alice", 0).assert_success();
    b.next_block();
    b.has(&[("alice", 0)]);
    let minted = b.mint("alice", 100);
    minted.assert_success();
    let events = minted.filter_events::<MintEvent>(&who("token"));
    assert_eq!(events.len(), 1);
    assert_eq!(
        events[0].topic(1).unwrap().as_ref(),
        who("alice").as_slice()
    );
    assert_eq!(events[0].payload().amount, 100);
    // One block takes two to one player and one to another.
    b.mint("alice", 20).assert_success();
    b.mint("bob", 3).assert_success();
    b.next_block();
    b.has(&[("alice", 120), ("bob", 3)]);
}

#[test]
fn no_more_is_minted_than_can_be_counted() {
    let b = Bank::new(&[("alice", MAX - 1)]);
    fails(b.mint("alice", 2), ERC20Error::TooLarge);
    fails(b.mint("bob", 2), ERC20Error::TooLarge);
    b.mint("bob", 1).assert_success();
    // There was room for either.
    too_late(b.mint("carol", 1));
    b.next_block();
    b.has(&[("alice", MAX - 1), ("bob", 1), ("carol", 0)]);
    fails(b.mint("carol", 1), ERC20Error::TooLarge);
    b.transfer("alice", "bob", MAX - 1).assert_success();
    b.next_block();
    b.has(&[("alice", 0), ("bob", MAX)]);
}

#[test]
fn a_transfer_moves_what_its_sender_has() {
    let b = Bank::new(&[("alice", 100)]);
    let moved = b.transfer("alice", "bob", 30);
    moved.assert_success();
    let events = moved.filter_events::<TransferEvent>(&who("token"));
    assert_eq!(events.len(), 1);
    assert_eq!(
        events[0].topic(1).unwrap().as_ref(),
        who("alice").as_slice()
    );
    assert_eq!(events[0].topic(2).unwrap().as_ref(), who("bob").as_slice());
    assert_eq!(events[0].payload().amount, 30);
    b.next_block();
    b.has(&[("alice", 70), ("bob", 30)]);
    for amount in [71, MAX, -1, i128::MIN] {
        fails(b.transfer("alice", "bob", amount), ERC20Error::TooLarge);
    }
    fails(b.transfer("carol", "bob", 1), ERC20Error::TooLarge);
    b.transfer("carol", "bob", 0).assert_success();
    b.next_block();
    // All of it to themselves, then all of it away.
    b.transfer("alice", "alice", 70).assert_success();
    b.next_block();
    b.has(&[("alice", 70), ("bob", 30)]);
    fails(b.transfer("alice", "alice", 71), ERC20Error::TooLarge);
    b.transfer("alice", "bob", 70).assert_success();
    b.next_block();
    b.has(&[("alice", 0), ("bob", 100)]);
}

#[test]
fn a_block_does_not_spend_the_same_twice() {
    let b = Bank::new(&[("alice", 100), ("bob", 10)]);
    b.transfer("alice", "bob", 60).assert_success();
    too_late(b.transfer("alice", "carol", 60));
    too_late(b.exit("alice", A, 60));
    // Bob gets it with the next block.
    fails(b.transfer("bob", "carol", 11), ERC20Error::TooLarge);
    // What is left goes, and others pay whom they like.
    b.transfer("alice", "carol", 40).assert_success();
    b.transfer("bob", "carol", 10).assert_success();
    b.next_block();
    b.has(&[("alice", 0), ("bob", 60), ("carol", 50)]);
}

#[test]
fn an_allowance_is_spent_once() {
    let b = Bank::new(&[("alice", 100)]);
    fails(b.pull("carol", "alice", "carol", 1), ERC20Error::TooLarge);
    let allowed = b.allow("alice", "carol", 25);
    allowed.assert_success();
    let events = allowed.filter_events::<AllowanceChangeEvent>(&who("token"));
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].payload().difference, 25);
    b.next_block();
    // Nobody else's, and not the other way around.
    fails(b.pull("bob", "alice", "bob", 1), ERC20Error::TooLarge);
    fails(b.pull("alice", "carol", "alice", 1), ERC20Error::TooLarge);
    for amount in [26, MAX, -1, i128::MIN] {
        fails(
            b.pull("carol", "alice", "bob", amount),
            ERC20Error::TooLarge,
        );
    }
    b.pull("carol", "alice", "bob", 15).assert_success();
    too_late(b.pull("carol", "alice", "bob", 15));
    b.next_block();
    assert_eq!(b.allowance("alice", "carol"), 10);
    b.pull("carol", "alice", "carol", 10).assert_success();
    b.next_block();
    fails(b.pull("carol", "alice", "carol", 1), ERC20Error::TooLarge);
    b.pull("carol", "alice", "carol", 0).assert_success();
    b.next_block();
    b.has(&[("alice", 75), ("bob", 15), ("carol", 10)]);
}

#[test]
fn an_allowance_moves_no_more_than_there_is() {
    let b = Bank::new(&[("alice", 100)]);
    b.allow("alice", "carol", MAX).assert_success();
    b.next_block();
    fails(b.allow("alice", "carol", 1), ERC20Error::TooLarge);
    fails(b.pull("carol", "alice", "carol", 101), ERC20Error::TooLarge);
    b.next_block();
    assert_eq!(b.allowance("alice", "carol"), MAX);
    b.pull("carol", "alice", "carol", 100).assert_success();
    b.next_block();
    assert_eq!(b.allowance("alice", "carol"), MAX - 100);
    b.has(&[("alice", 0), ("carol", 100)]);
}

#[test]
fn an_allowance_can_be_taken_back() {
    let b = Bank::new(&[("alice", 100)]);
    b.allow("alice", "carol", 25).assert_success();
    b.next_block();
    for less in [-26, -MAX, i128::MIN] {
        fails(b.allow("alice", "carol", less), ERC20Error::TooLarge);
    }
    b.allow("alice", "carol", -20).assert_success();
    b.next_block();
    assert_eq!(b.allowance("alice", "carol"), 5);
    fails(b.pull("carol", "alice", "carol", 6), ERC20Error::TooLarge);
    // Only by its owner.
    b.disallow("carol", "alice").assert_success();
    b.next_block();
    assert_eq!(b.allowance("alice", "carol"), 5);
    let gone = b.disallow("alice", "carol");
    gone.assert_success();
    let events = gone.filter_events::<AllowanceDeleteEvent>(&who("token"));
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].payload().removed, 5);
    // In the same block it is already gone, and is not taken back twice.
    too_late(b.disallow("alice", "carol"));
    too_late(b.pull("carol", "alice", "carol", 5));
    b.next_block();
    assert_eq!(b.allowance("alice", "carol"), 0);
    fails(b.pull("carol", "alice", "carol", 1), ERC20Error::TooLarge);
    b.has(&[("alice", 100), ("carol", 0)]);
}

#[test]
fn nobody_can_hold_up_a_deposit_by_deleting_their_balance() {
    let b = Bank::new(&[("bob", 5)]);
    let delete = |name| b.run(name, || token().delete_balance());
    fails(delete("bob"), ERC20Error::BalanceNotZero);
    delete("alice").assert_success();
    b.mint("alice", 100).assert_success();
    b.next_block();
    b.has(&[("alice", 100), ("bob", 5)]);
    // Nor lose one that came in the same block.
    b.mint("carol", 7).assert_success();
    delete("carol").assert_success();
    b.next_block();
    b.has(&[("alice", 100), ("bob", 5), ("carol", 7)]);
}

#[test]
fn an_exit_destroys_what_is_paid_out() {
    let b = Bank::new(&[("alice", 100), ("bob", 100)]);
    for amount in [0, -1, i128::MIN, 101, MAX] {
        fails(b.exit("alice", A, amount), ERC20Error::TooLarge);
    }
    fails(b.exit("carol", A, 1), ERC20Error::TooLarge);
    // The totals of each player and each address are their own.
    for (player, to, amount, total) in [
        ("alice", A, 30, 30),
        ("alice", B, 20, 20),
        ("alice", C, 5, 5),
        ("bob", A, 7, 7),
        ("alice", A, 10, 40),
        ("bob", A, 93, 100),
        ("alice", A, 35, 75),
    ] {
        let left = b.balance(player) - amount;
        let exit = b.exit(player, to, amount);
        assert_eq!(exited(&exit), (who(player), to, amount, total));
        b.next_block();
        assert_eq!(b.balance(player), left);
    }
    b.has(&[("alice", 0), ("bob", 0)]);
    fails(b.exit("alice", A, 1), ERC20Error::TooLarge);
}

#[test]
fn a_contract_says_only_what_it_holds_itself() {
    let b = Bank::empty();
    let hold = |amount| {
        b.run("alice", move || {
            FlybyTokenClient::new(&who("token")).hold_for(7, &who("bob"), amount)
        })
    };
    for amount in [5, 0] {
        let said = hold(amount);
        let said = said.filter_events::<HoldEvent>(&who("token"));
        assert_eq!(said.len(), 1);
        assert_eq!(
            said[0].topic(1).unwrap().as_ref(),
            who("alice").into_inner()
        );
        assert_eq!(said[0].topic(2).unwrap().as_ref(), who("bob").into_inner());
        let held = said[0].payload();
        assert_eq!((held.id, held.amount), (7, amount));
    }
    fails(hold(-1), ERC20Error::TooLarge);
    let said = b.run("alice", || {
        FlybyTokenClient::new(&who("token")).hold_times(7, 36)
    });
    let said = said.filter_events::<HoldTimesEvent>(&who("token"));
    assert_eq!(said.len(), 1);
    assert_eq!(
        said[0].topic(1).unwrap().as_ref(),
        who("alice").into_inner()
    );
    let held = said[0].payload();
    assert_eq!((held.id, held.times), (7, 36));
}

/// Until Stellar has paid it, it is not the contract's any more, which has no key to leave with.
#[test]
fn what_a_contract_pays_out_is_its_recipients_at_once() {
    let b = Bank::new(&[("shop", 100), ("stall", 100)]);
    let pay_out = |from: &str, to: StellarAddress, amount: i128, fails: bool| {
        b.run(from, move || {
            FlybyTokenClient::new(&who("token")).pay_out(&to, amount);
            ensure(!fails, ERC20Error::BalanceNotZero);
        })
    };
    for amount in [0, -1, 101] {
        fails(pay_out("shop", A, amount, false), ERC20Error::TooLarge);
    }
    // A call that fails afterwards has paid nothing.
    fails(pay_out("shop", A, 30, true), ERC20Error::BalanceNotZero);
    b.next_block();
    b.has(&[("shop", 100), ("stall", 100)]);
    // All that was ever sent there this way counts together, whoever sent it.
    for (from, amount, total) in [("shop", 30, 30), ("stall", 20, 50), ("shop", 70, 120)] {
        let run = pay_out(from, A, amount, false);
        let stand_in: ContractAddress = b.run("anyone", || A.stand_in()).assert_return_as();
        assert_eq!(exited(&run), (stand_in, A, amount, total));
        let moved = run.filter_events::<TransferEvent>(&who("token"));
        assert_eq!(moved.len(), 1);
        assert_eq!(moved[0].topic(1).unwrap().as_ref(), who(from).as_slice());
        assert_eq!(moved[0].topic(2).unwrap().as_ref(), stand_in.as_slice());
        assert_eq!(moved[0].payload().amount, amount);
        b.next_block();
    }
    b.has(&[("shop", 0), ("stall", 80)]);
    // What it takes out by itself is counted apart.
    assert_eq!(exited(&b.exit("stall", A, 5)), (who("stall"), A, 5, 5));
}

/// The hub's tests have the same two.
#[test]
fn a_stellar_address_has_the_same_stand_in_as_on_the_hub() {
    let b = Bank::empty();
    for (address, expected) in [
        (
            StellarAddress::Account([7; 32]),
            "fc927bb4a3e5419fc49658671bc16aef7b3f777a081882cc88bf3e90fd253f8f",
        ),
        (
            StellarAddress::Contract([7; 32]),
            "959ff8749a37737d967b850744346a5cedef2528e57ce91b1d50d5af7267fedf",
        ),
    ] {
        let run = b.run("alice", move || address.stand_in());
        let stand_in: ContractAddress = run.assert_return_as();
        let hex = stand_in.as_slice().iter().map(|b| format!("{b:02x}"));
        assert_eq!(hex.collect::<String>(), expected);
    }
}

#[test]
fn a_block_has_one_exit_to_an_address() {
    let b = Bank::new(&[("alice", 100), ("bob", 100)]);
    b.exit("alice", A, 30).assert_success();
    // Both would say the same total, and the hub would pay one of them.
    too_late(b.exit("alice", A, 30));
    too_late(b.exit("alice", A, 10));
    // More than she has left.
    too_late(b.exit("alice", B, 80));
    too_late(b.transfer("alice", "bob", 80));
    // Neither another address nor another player has to wait.
    assert_eq!(exited(&b.exit("alice", B, 70)).3, 70);
    assert_eq!(exited(&b.exit("bob", A, 100)).3, 100);
    b.next_block();
    b.has(&[("alice", 0), ("bob", 0)]);
}

#[test]
fn an_exit_that_cannot_be_counted_burns_nothing() {
    let b = Bank::new(&[("alice", MAX)]);
    assert_eq!(exited(&b.exit("alice", A, MAX)).3, MAX);
    b.next_block();
    b.mint("alice", 1).assert_success();
    b.next_block();
    fails(b.exit("alice", A, 1), ERC20Error::TooLarge);
    b.next_block();
    b.has(&[("alice", 1)]);
    assert_eq!(exited(&b.exit("alice", B, 1)).3, 1);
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

/// Whatever is called, up to four at once: everybody has what the calls that went through say, and
/// the hub, which pays what a total has grown by, pays what was destroyed here.
#[test]
fn the_money_always_adds_up() {
    const NAMES: [&str; 3] = ["alice", "bob", "carol"];
    let mut went_through = [0; 6];
    for seed in 1..=3 {
        let b = Bank::new(&[]);
        let mut draw = Draw(0x9E37_79B9_7F4A_7C15 ^ seed);
        let (mut minted, mut paid) = (0, 0);
        let mut has = [0; 3];
        let mut may = [[0; 3]; 3];
        let mut totals = BTreeMap::new();
        for _ in 0..40 {
            for _ in 0..=draw.below(4) {
                let [i, j, k] = [0; 3].map(|_| draw.below(3) as usize);
                let amount = draw.below(60) as i128;
                let what = draw.below(6) as usize;
                let call = match what {
                    0 => b.mint(NAMES[i], amount),
                    1 => b.transfer(NAMES[i], NAMES[j], amount),
                    2 => b.allow(NAMES[i], NAMES[k], amount),
                    3 => b.allow(NAMES[i], NAMES[k], -amount),
                    4 => b.pull(NAMES[k], NAMES[i], NAMES[j], amount),
                    _ => b.exit(NAMES[i], [A, B, C][j], amount),
                };
                if !call.is_success() {
                    continue;
                }
                went_through[what] += 1;
                match what {
                    0 => {
                        minted += amount;
                        has[i] += amount;
                    }
                    2 => may[i][k] += amount,
                    3 => may[i][k] -= amount,
                    5 => {
                        has[i] -= amount;
                        let total = exited(&call).3;
                        paid += total - totals.insert((i, j), total).unwrap_or(0);
                    }
                    _ => {
                        has[i] -= amount;
                        has[j] += amount;
                        if what == 4 {
                            may[i][k] -= amount;
                        }
                    }
                }
            }
            b.next_block();
            assert!(has.iter().chain(may.as_flattened()).all(|&n| n >= 0));
            assert_eq!(NAMES.map(|name| b.balance(name)), has);
            assert_eq!(NAMES.map(|i| NAMES.map(|k| b.allowance(i, k))), may);
            assert_eq!(b.supply(), has.iter().sum::<i128>());
            assert_eq!(b.supply(), minted - paid);
        }
    }
    assert!(went_through.iter().all(|&n| n > 5), "{went_through:?}");
}
