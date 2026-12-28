use flyby_engine::*;
use flyby_testapp::AppClient;
use flyby_token::{ERC20Client, ERC20Error};
use thruput_sdk::crypto::sha256;
use thruput_sdk::*;

const HOME: StellarAddress = StellarAddress::Contract([7; 32]);
const XLM: StellarAddress = StellarAddress::Contract([8; 32]);
/// The operator allowed it on Stellar, and has not added it here.
const NEW: StellarAddress = StellarAddress::Contract([9; 32]);

fn who(name: &str) -> ContractAddress {
    ContractAddress::named(name)
}

fn port() -> FlybyPortClient {
    FlybyPortClient::new(&who("port"))
}

fn token() -> ERC20Client {
    ERC20Client::new(&who("token"))
}

fn bytes<const N: u32>(all: &[u8]) -> types::BytesM<N> {
    all.try_into().unwrap()
}

/// `size` bytes, no part of which looks like the next.
fn long(size: usize) -> Vec<u8> {
    (0..size).map(|n| (n % 251) as u8).collect()
}

/// What an arrival can bring.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Bring {
    /// 100 to alice.
    Deposit,
    Record,
    /// A record that goes straight back.
    Refused,
}
use Bring::*;
const ALL: [Bring; 3] = [Deposit, Record, Refused];

struct Session(TestEnvironmentHandle);

impl Session {
    fn empty() -> Self {
        let env = TestEnvironment::no_cost();
        flyby_port::register_mock_contract(&env).deploy_contract_to(&who("port"));
        flyby_token::register_mock_contract(&env).deploy_contract_to(&who("token"));
        flyby_testapp::register_mock_contract(&env).deploy_contract_to(&who("app"));
        Session(env)
    }

    fn new() -> Self {
        let s = Self::empty();
        s.run("operator", || {
            port().initialize(&who("operator"));
            token().initialize(&who("port"));
        })
        .assert_success();
        s.next_block();
        s.add_token(XLM, "token").assert_success();
        s.next_block();
        s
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

    fn add_token(&self, stellar: StellarAddress, name: &'static str) -> TransactResult {
        self.run("operator", move || port().add_token(&stellar, &who(name)))
    }

    fn credit(&self, arrival: u64, player: &'static str, amount: i128) -> TransactResult {
        self.run("operator", move || {
            port().credit(arrival, &XLM, &who(player), amount)
        })
    }

    fn defer(&self, arrival: u64) -> TransactResult {
        self.run("operator", move || port().defer(arrival))
    }

    fn bring(&self, caller: &str, what: Bring, arrival: u64) -> TransactResult {
        self.run(caller, move || {
            let (key, state) = (bytes(b"key"), bytes(b"state"));
            match what {
                Deposit => port().credit(arrival, &XLM, &who("alice"), 100),
                Record => port().receive(arrival, &who("app"), &HOME, key, state, bytes(b"data")),
                Refused => port().refuse(arrival, &HOME, key, state),
            }
        })
    }

    fn commit(&self, caller: &str, record: u64, state: Vec<u8>) -> TransactResult {
        self.run(caller, move || port().commit(record, bytes(&state)))
    }

    fn release(&self, caller: &str, record: u64, state: Vec<u8>) -> TransactResult {
        self.run(caller, move || port().release(record, bytes(&state)))
    }

    fn act(&self, caller: &str, record: u64, data: Vec<u8>) -> TransactResult {
        self.run(caller, move || port().act(record, &XLM, bytes(&data)))
    }

    fn balance(&self, name: &'static str) -> i128 {
        self.run("anyone", move || token().get_balance_of(&who(name)))
            .assert_return_as()
    }

    fn supply(&self) -> i128 {
        self.run("anyone", || token().total_supply())
            .assert_return_as()
    }

    fn next_arrival(&self) -> u64 {
        self.run("anyone", || port().next_arrival())
            .assert_return_as()
    }

    fn record(&self, record: u64) -> Option<Delegation> {
        self.run("anyone", move || port().delegation(record))
            .assert_return_as()
    }

    fn received(&self, record: u64) -> Option<[u8; 32]> {
        self.run("anyone", move || {
            AppClient::new(&who("app")).received(record)
        })
        .assert_return_as()
    }

    fn token(&self, stellar: StellarAddress) -> Option<ContractAddress> {
        self.run("anyone", move || port().token(&stellar))
            .assert_return_as()
    }

    fn hash(&self, all: Vec<u8>) -> [u8; 32] {
        self.run("anyone", move || *sha256(&all)).assert_return_as()
    }
}

#[track_caller]
fn fails(result: TransactResult, error: PortError) {
    assert_eq!(result.assert_abort_as::<PortError>(), error);
}

/// It ran on what the block before had left, and another was first.
#[track_caller]
fn too_late(result: TransactResult) {
    result.assert_commit_failed_nondeterministically();
}

fn number(topic: &[u8]) -> u64 {
    u64::from_be_bytes(topic[24..].try_into().unwrap())
}

#[derive(Debug, PartialEq)]
struct Commit {
    record: u64,
    app: StellarAddress,
    key: Vec<u8>,
    number: u64,
    state: Vec<u8>,
    release: bool,
}

/// The one commit in here as the gateway reads it, a long state put back together.
#[track_caller]
fn commit(result: &TransactResult) -> Commit {
    result.assert_success();
    let parts = result.filter_events::<StateEvent>(&who("port"));
    let commits = result.filter_events::<CommitEvent>(&who("port"));
    assert_eq!(commits.len(), 1);
    let record = number(commits[0].topic(1).unwrap().as_ref());
    let mut state = vec![];
    for part in &parts {
        assert_eq!(number(part.topic(1).unwrap().as_ref()), record);
        state.extend_from_slice(part.payload().part.as_slice());
    }
    let c = commits[0].payload();
    state.extend_from_slice(c.state.as_slice());
    // No event more than it takes.
    assert_eq!(parts.len(), state.len().saturating_sub(1) / PART as usize);
    Commit {
        record,
        app: c.app,
        key: c.key.as_slice().to_vec(),
        number: c.number,
        state,
        release: c.release,
    }
}

/// What the port says of a record that arrived: its number, its app here and on Stellar, its key,
/// and the hashes of its state and data.
#[track_caller]
fn arrived(
    result: &TransactResult,
) -> (u64, ContractAddress, StellarAddress, Vec<u8>, [[u8; 32]; 2]) {
    result.assert_success();
    let events = result.filter_events::<ReceiveEvent>(&who("port"));
    assert_eq!(events.len(), 1);
    let arrival = number(events[0].topic(1).unwrap().as_ref());
    let e = events[0].payload();
    let key = e.key.as_slice().to_vec();
    (arrival, e.engine_app, e.app, key, [e.state, e.data])
}

#[test]
fn a_port_starts_once() {
    let s = Session::empty();
    let start = |name: &'static str| s.run(name, move || port().initialize(&who(name)));
    start("operator").assert_success();
    too_late(start("operator"));
    too_late(start("mallory"));
    s.next_block();
    fails(start("mallory"), PortError::AlreadyInitialized);
    fails(start("operator"), PortError::AlreadyInitialized);
    let operator = s.run("anyone", || port().operator());
    assert_eq!(
        operator.assert_return_as::<ContractAddress>(),
        who("operator")
    );
    assert_eq!(s.next_arrival(), 1);
}

#[test]
fn a_deposit_is_credited_to_its_player() {
    let s = Session::new();
    let credited = s.credit(1, "alice", 70);
    credited.assert_success();
    let events = credited.filter_events::<CreditEvent>(&who("port"));
    assert_eq!(events.len(), 1);
    assert_eq!(number(events[0].topic(1).unwrap().as_ref()), 1);
    let credit = events[0].payload();
    assert_eq!((credit.stellar, credit.token), (XLM, who("token")));
    assert_eq!((credit.player, credit.amount), (who("alice"), 70));
    s.next_block();
    s.credit(2, "bob", 30).assert_success();
    s.next_block();
    s.credit(3, "alice", 5).assert_success();
    s.next_block();
    assert_eq!((s.balance("alice"), s.balance("bob")), (75, 30));
    assert_eq!((s.supply(), s.next_arrival()), (105, 4));
}

#[test]
fn an_arrival_is_taken_once_whatever_it_brought() {
    let s = Session::new();
    for (arrival, first) in (1..).zip(ALL) {
        s.bring("operator", first, arrival).assert_success();
        for again in ALL {
            // In the same block it still looks due.
            too_late(s.bring("operator", again, arrival));
        }
        s.next_block();
    }
    for arrival in 1..=3 {
        for again in ALL {
            fails(s.bring("operator", again, arrival), PortError::WrongArrival);
        }
        fails(s.defer(arrival), PortError::WrongArrival);
    }
    s.next_block();
    assert_eq!((s.balance("alice"), s.supply()), (100, 100));
    assert_eq!(s.next_arrival(), 4);
    let here = [1, 2, 3].map(|record| s.record(record).is_some());
    assert_eq!(here, [false, true, false]);
}

#[test]
fn arrivals_are_taken_in_order() {
    let s = Session::new();
    for arrival in [0, 2, 3, u64::MAX] {
        for what in ALL {
            fails(s.bring("operator", what, arrival), PortError::WrongArrival);
        }
        fails(s.defer(arrival), PortError::WrongArrival);
    }
    s.credit(1, "alice", 100).assert_success();
    // The next one is due in the next block.
    fails(s.credit(2, "alice", 100), PortError::WrongArrival);
    s.next_block();
    assert_eq!((s.supply(), s.next_arrival()), (100, 2));
}

#[test]
fn only_the_operator_brings_things_in() {
    let s = Session::new();
    s.defer(1).assert_success();
    s.next_block();
    for caller in ["alice", "app", "token"] {
        for what in ALL {
            // The one that waits, and the one that is due.
            fails(s.bring(caller, what, 1), PortError::NotOperator);
            fails(s.bring(caller, what, 2), PortError::NotOperator);
        }
        fails(s.run(caller, || port().defer(2)), PortError::NotOperator);
        fails(
            s.run(caller, || port().add_token(&NEW, &who("token"))),
            PortError::NotOperator,
        );
    }
    s.next_block();
    assert_eq!((s.supply(), s.next_arrival()), (0, 2));
    assert_eq!(s.token(NEW), None);
}

#[test]
fn a_deposit_is_from_nothing_to_all_there_can_be() {
    let s = Session::new();
    let too_large = |refused: TransactResult| {
        assert_eq!(
            refused.assert_abort_as::<ERC20Error>(),
            ERC20Error::TooLarge
        )
    };
    too_large(s.credit(1, "alice", -1));
    too_large(s.credit(1, "alice", i128::MIN));
    s.next_block();
    assert_eq!(s.next_arrival(), 1);
    s.credit(1, "alice", 0).assert_success();
    s.next_block();
    assert_eq!((s.balance("alice"), s.next_arrival()), (0, 2));
    s.credit(2, "alice", i128::MAX).assert_success();
    s.next_block();
    // It stays due, and arrives once there is room.
    too_large(s.credit(3, "bob", 1));
    s.next_block();
    assert_eq!((s.balance("bob"), s.next_arrival()), (0, 3));
    s.run("alice", || {
        FlybyTokenClient::new(&who("token")).exit(&HOME, i128::MAX)
    })
    .assert_success();
    s.next_block();
    s.credit(3, "bob", 1).assert_success();
    s.next_block();
    assert_eq!((s.balance("alice"), s.balance("bob")), (0, 1));
    assert_eq!(s.supply(), 1);
}

#[test]
fn a_deposit_of_an_unknown_token_waits_until_it_is_known() {
    let s = Session::new();
    let credit = || s.run("operator", || port().credit(1, &NEW, &who("alice"), 100));
    fails(credit(), PortError::UnknownToken);
    s.next_block();
    assert_eq!(s.next_arrival(), 1);
    s.defer(1).assert_success();
    s.next_block();
    fails(credit(), PortError::UnknownToken);
    s.credit(2, "bob", 5).assert_success();
    s.next_block();
    s.add_token(NEW, "token").assert_success();
    s.next_block();
    credit().assert_success();
    too_late(credit());
    s.next_block();
    fails(credit(), PortError::WrongArrival);
    assert_eq!((s.balance("alice"), s.balance("bob")), (100, 5));
}

#[test]
fn a_deferred_arrival_is_taken_once_whatever_it_brought() {
    for what in ALL {
        let s = Session::new();
        s.defer(1).assert_success();
        too_late(s.defer(1));
        s.next_block();
        fails(s.defer(1), PortError::WrongArrival);
        assert_eq!(s.next_arrival(), 2);
        s.credit(2, "bob", 5).assert_success();
        s.next_block();
        s.bring("operator", what, 1).assert_success();
        for again in ALL {
            too_late(s.bring("operator", again, 1));
        }
        s.next_block();
        for again in ALL {
            fails(s.bring("operator", again, 1), PortError::WrongArrival);
        }
        let deposited = if what == Deposit { 100 } else { 0 };
        assert_eq!((s.balance("alice"), s.supply()), (deposited, deposited + 5));
        assert_eq!(s.record(1).is_some(), what == Record);
        assert_eq!(s.next_arrival(), 3);
    }
}

#[test]
fn deposits_that_share_a_block_all_arrive() {
    let s = Session::new();
    s.defer(1).assert_success();
    too_late(s.credit(1, "alice", 100));
    s.next_block();
    s.defer(2).assert_success();
    s.next_block();
    // Two to one player, and one to another.
    s.credit(1, "alice", 100).assert_success();
    s.credit(3, "alice", 20).assert_success();
    s.credit(2, "bob", 3).assert_success();
    s.next_block();
    assert_eq!((s.balance("alice"), s.balance("bob")), (120, 3));
    assert_eq!((s.supply(), s.next_arrival()), (123, 4));
}

#[test]
fn a_record_reaches_its_app_whole() {
    let s = Session::new();
    // Empty, small, and the most that the hub lets through.
    for (arrival, sizes) in (1..).zip([[0, 0, 0], [3, 8, 32], [128, 4096, 768]]) {
        let [key, state, data] = sizes.map(long);
        let all = [HOME.to_stellar().as_slice(), &key, &state, &data].concat();
        let hashes = [s.hash(state.clone()), s.hash(data.clone())];
        let name = key.clone();
        let taken = s.run("operator", move || {
            let (key, state, data) = (bytes(&key), bytes(&state), bytes(&data));
            port().receive(arrival, &who("app"), &HOME, key, state, data)
        });
        let expected = (arrival, who("app"), HOME, name.clone(), hashes);
        assert_eq!(arrived(&taken), expected);
        assert!(taken.filter_events::<CommitEvent>(&who("port")).is_empty());
        s.next_block();
        assert_eq!(s.received(arrival), Some(s.hash(all)));
        let record = Delegation {
            engine_app: who("app"),
            app: HOME,
            key: bytes(&name),
            commits: 0,
        };
        assert_eq!(s.record(arrival), Some(record));
    }
}

#[test]
fn a_record_its_app_will_not_take_goes_back_once() {
    let s = Session::new();
    let refused = s.run("operator", || {
        let (key, state) = (bytes(b"key"), bytes(b"state"));
        port().receive(1, &who("app"), &HOME, key, state, bytes(b"no"))
    });
    assert!(!refused.is_success());
    s.next_block();
    assert_eq!((s.next_arrival(), s.record(1)), (1, None));

    for (arrival, size) in (1..).zip([0, 5, 4096]) {
        let state = long(size);
        let back = s.run("operator", move || {
            port().refuse(arrival, &HOME, bytes(&long(128)), bytes(&long(size)))
        });
        // It names the port, as no app has it.
        let hashes = [s.hash(state.clone()), s.hash(vec![])];
        let expected = (arrival, who("port"), HOME, long(128), hashes);
        assert_eq!(arrived(&back), expected);
        assert_eq!(
            commit(&back),
            Commit {
                record: arrival,
                app: HOME,
                key: long(128),
                number: 1,
                state,
                release: true,
            }
        );
        s.next_block();
        assert_eq!((s.record(arrival), s.received(arrival)), (None, None));
        for caller in ["app", "operator"] {
            let again = s.release(caller, arrival, vec![1]);
            fails(again, PortError::NotYourRecord);
        }
        assert_eq!(s.next_arrival(), arrival + 1);
    }
}

#[test]
fn commits_are_whole_and_numbered_and_the_last_gives_the_record_back() {
    let s = Session::new();
    s.run("operator", || {
        let key = bytes(&long(128));
        port().receive(1, &who("app"), &HOME, key, bytes(&[]), bytes(&[]))
    })
    .assert_success();
    s.next_block();
    let expected = |number, size, release| Commit {
        record: 1,
        app: HOME,
        key: long(128),
        number,
        state: long(size),
        release,
    };
    for (number, size) in (1..).zip([0, 1, 767, 768, 769, 1536, 1537, 4096]) {
        let sent = s.commit("app", 1, long(size));
        assert_eq!(commit(&sent), expected(number, size, false));
        s.next_block();
        assert_eq!(s.record(1).unwrap().commits, number);
    }
    let last = s.release("app", 1, long(4096));
    assert_eq!(commit(&last), expected(9, 4096, true));
    s.next_block();
    assert_eq!(s.record(1), None);
    fails(s.commit("app", 1, vec![1]), PortError::NotYourRecord);
    fails(s.release("app", 1, vec![1]), PortError::NotYourRecord);
    fails(s.act("app", 1, vec![1]), PortError::NotYourRecord);
}

#[test]
fn an_app_reaches_its_own_records_only() {
    let s = Session::new();
    for record in [1, 2] {
        s.bring("operator", Record, record).assert_success();
        s.next_block();
    }
    let refused = |caller, record| {
        for call in [Session::commit, Session::release, Session::act] {
            fails(call(&s, caller, record, vec![1]), PortError::NotYourRecord);
        }
    };
    for caller in ["alice", "operator", "token"] {
        refused(caller, 1);
    }
    for nothing in [0, 3, u64::MAX] {
        refused("app", nothing);
    }
    s.next_block();
    // Giving one back leaves the other as it was.
    let gone = s.run("operator", || {
        FlybyAppClient::new(&who("app")).flyby_release(1)
    });
    assert_eq!((commit(&gone).record, commit(&gone).number), (1, 1));
    s.next_block();
    assert_eq!(s.record(1), None);
    assert_eq!(s.record(2).unwrap().commits, 0);
    let other = commit(&s.commit("app", 2, vec![1]));
    assert_eq!((other.record, other.number), (2, 1));
}

#[test]
fn a_block_has_one_commit_of_a_record() {
    let s = Session::new();
    for record in [1, 2, 3] {
        s.bring("operator", Record, record).assert_success();
        s.next_block();
    }
    s.commit("app", 1, vec![1]).assert_success();
    too_late(s.commit("app", 1, vec![1]));
    too_late(s.release("app", 1, vec![1]));
    s.release("app", 2, vec![1]).assert_success();
    too_late(s.release("app", 2, vec![1]));
    too_late(s.commit("app", 2, vec![1]));
    // An action goes nowhere without a commit, and that comes too late.
    too_late(s.run("app", || {
        port().act(2, &XLM, bytes(&[1]));
        port().commit(2, bytes(&[1]));
    }));
    // Other records do not wait for them.
    s.commit("app", 3, vec![1]).assert_success();
    s.next_block();
    let commits = [1, 2, 3].map(|record| s.record(record).map(|r| r.commits));
    assert_eq!(commits, [Some(1), None, Some(1)]);
    assert_eq!(commit(&s.release("app", 1, vec![1])).number, 2);
}

#[test]
fn an_action_says_what_its_app_asked() {
    let s = Session::new();
    s.bring("operator", Record, 1).assert_success();
    s.next_block();
    for size in [0, 1, 768] {
        let acted = s.act("app", 1, long(size));
        acted.assert_success();
        let events = acted.filter_events::<ActionEvent>(&who("port"));
        assert_eq!(events.len(), 1);
        assert_eq!(number(events[0].topic(1).unwrap().as_ref()), 1);
        let action = events[0].payload();
        assert_eq!((action.app, action.contract), (HOME, XLM));
        assert_eq!(action.data.as_slice(), long(size));
    }
    s.next_block();
    assert_eq!(s.record(1).unwrap().commits, 0);
}

#[test]
fn a_token_is_the_one_the_operator_named_last() {
    let s = Session::new();
    s.add_token(NEW, "other").assert_success();
    too_late(s.add_token(NEW, "other"));
    too_late(s.add_token(NEW, "token"));
    s.next_block();
    assert_eq!(s.token(NEW), Some(who("other")));
    s.add_token(NEW, "token").assert_success();
    s.next_block();
    assert_eq!(s.token(NEW), Some(who("token")));
    assert_eq!(s.token(XLM), Some(who("token")));
}
