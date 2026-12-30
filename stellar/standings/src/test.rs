extern crate std;

use super::*;
use flyby_hub::testutils::TestHub;
use soroban_sdk::testutils::{
    storage::Instance as _, Address as _, Deployer as _, Ledger as _, LedgerInfo,
};
use soroban_sdk::{IntoVal, Symbol, Val};

struct World {
    chain: Env,
    hub: TestHub,
    game: StandingsClient<'static>,
    operator: u32,
}

fn world() -> World {
    let chain = Env::default();
    chain.mock_all_auths();
    let hub = TestHub::new(&chain);
    let host = Address::generate(&chain);
    let game = chain.register(Standings, (hub.hub.address.clone(), host));
    World {
        operator: hub.operator,
        game: StandingsClient::new(&chain, &game),
        hub,
        chain,
    }
}

impl World {
    fn open(&self) -> u64 {
        let engine_app = BytesN::from_array(&self.chain, &[9; 32]);
        self.game.open(&self.operator, &engine_app)
    }

    fn commit(&self, delegation: u64, number: u64, state: &Bytes, release: bool) -> bool {
        let (app, key) = (&self.game.address, &room(&self.chain));
        self.hub
            .commit(app, key, delegation, number, state, release, None)
    }

    fn won(&self, score: u32) -> Bytes {
        let mut state = Bytes::from_array(&self.chain, &[5; 32]);
        state.extend_from_array(&score.to_be_bytes());
        state
    }

    fn state(&self, standings: &[([u8; 32], u32)]) -> Bytes {
        let mut state = Bytes::new(&self.chain);
        for (player, score) in standings {
            state.extend_from_array(player);
            state.extend_from_array(&score.to_be_bytes());
        }
        state
    }

    fn ranked(&self, scores: &[u32]) -> Bytes {
        let players = (1..).map(|n| [n; 32]);
        let standings: std::vec::Vec<_> = players.zip(scores.iter().copied()).collect();
        self.state(&standings)
    }

    fn score(&self) -> std::vec::Vec<u32> {
        self.game.standings().iter().map(|w| w.score).collect()
    }
}

#[test]
fn standings_follow_the_session_and_come_home() {
    let w = world();
    assert!(w.score().is_empty());
    let room = w.open();
    assert!(w
        .game
        .try_open(&w.operator, &BytesN::from_array(&w.chain, &[9; 32]))
        .is_err());
    assert!(w.commit(room, 1, &w.won(1), false));
    assert_eq!(w.score(), [1]);
    w.game.close();
    assert!(w.commit(room, 2, &w.won(2), true));
    assert_eq!(w.score(), [2]);
    assert_eq!(
        w.game.standings().first().unwrap().player.to_array(),
        [5; 32]
    );
    assert_ne!(w.open(), room);
    assert_eq!(w.score(), [2]);
}

#[test]
fn a_silent_session_loses_the_room_but_not_what_it_committed() {
    let w = world();
    let room = w.open();
    assert!(w.commit(room, 1, &w.won(4), false));
    let ready = w.game.close();
    assert!(w.game.try_rollback().is_err());
    w.chain.ledger().set_sequence_number(ready);
    w.game.rollback();
    assert_eq!(w.score(), [4]);
    assert!(!w.commit(room, 2, &w.won(9), true));
    assert_eq!(w.score(), [4]);
}

#[test]
fn what_is_no_standings_is_refused() {
    let w = world();
    // One that comes home before anybody won.
    let room = w.open();
    assert!(w.commit(room, 1, &Bytes::new(&w.chain), true));
    let room = w.open();
    assert!(w.commit(room, 1, &w.won(4), true));
    let mut bad: std::vec::Vec<_> = [0, 1, 35, 37]
        .map(|length| Bytes::from_slice(&w.chain, &[7; 37][..length]))
        .into();
    bad.push(w.ranked(&[9; 21]));
    for bad in bad {
        let room = w.open();
        for release in [false, true] {
            assert!(!w.commit(room, 1, &bad, release));
        }
        let ready = w.game.close();
        w.chain.ledger().set_sequence_number(ready);
        w.game.rollback();
        assert_eq!(w.score(), [4]);
    }
    let room = w.open();
    assert!(w.commit(room, 1, &w.won(4), true));
}

#[test]
fn a_place_that_falls_is_refused() {
    let w = world();
    let room = w.open();
    assert!(w.commit(room, 1, &w.ranked(&[9, 5, 5]), false));
    let worse: [&[u32]; 7] = [
        &[],
        &[9, 5],
        &[8, 5, 5],
        &[9, 5, 4],
        &[10, 6, 4],
        &[5, 9, 5],
        &[9, 5, 5, 6],
    ];
    for scores in worse {
        for release in [false, true] {
            assert!(!w.commit(room, 2, &w.ranked(scores), release));
        }
    }
    assert_eq!(w.score(), [9, 5, 5]);
    assert!(w.commit(room, 2, &w.ranked(&[9, 6, 5, 1]), true));
}

/// Ranks as both games do: a player's score only rises, and into full standings gets who has more than the last.
fn rank(standings: &mut std::vec::Vec<([u8; 32], u32)>, player: u8, score: u32) {
    if let Some(known) = standings.iter_mut().find(|w| w.0 == [player; 32]) {
        known.1 = known.1.max(score);
    } else if standings.get(19).is_none_or(|last| last.1 < score) {
        standings.truncate(19);
        standings.push(([player; 32], score));
    }
    standings.sort_by_key(|w| core::cmp::Reverse(w.1));
}

#[test]
fn honest_standings_pass_whatever_happened_before() {
    let w = world();
    let mut random = 7u32;
    let mut next = |most: u32| {
        random = random.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        (random >> 8) % most
    };
    let (mut room, mut number, mut standings) = (w.open(), 0, std::vec![]);
    for _ in 0..400 {
        // Some commits never come.
        for _ in 0..1 + next(3) {
            let (player, score) = (next(40) as u8, 1 + next(200));
            rank(&mut standings, player, score);
        }
        number += 1;
        let home = next(20) == 0;
        assert!(w.commit(room, number, &w.state(&standings), home));
        if !home && next(20) == 0 {
            // Taken back.
            let ready = w.game.close();
            w.chain.ledger().set_sequence_number(ready);
            w.game.rollback();
        } else if !home {
            continue;
        }
        (room, number) = (w.open(), 0);
        let kept = w.game.standings();
        standings = kept
            .iter()
            .map(|w| (w.player.to_array(), w.score))
            .collect();
    }
    assert_eq!(standings.len(), 20);
}

#[test]
fn only_the_host_moves_the_room() {
    let w = world();
    w.open();
    w.chain.set_auths(&[]);
    let id = BytesN::from_array(&w.chain, &[9; 32]);
    assert!(w.game.try_open(&w.operator, &id).is_err());
    assert!(w.game.try_close().is_err());
    assert!(w.game.try_rollback().is_err());
    assert!(w
        .game
        .try_flyby_undelegate(&room(&w.chain), &w.won(9))
        .is_err());
}

/// An operator pays 1 XLM for a commit at most, and to keep a contract for longer costs more than that.
#[test]
fn what_the_hub_calls_keeps_the_contract_no_longer() {
    keeps_no_longer(world());
}

/// With the contract that is shipped, as most of what it costs to keep one is for its code.
#[test]
fn a_commit_costs_less_than_an_operator_pays_however_old_the_contract_is() {
    const SHIPPED: &[u8] = include_bytes!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../contracts/stellar/flyby_standings.wasm"
    ));
    let mut w = world();
    let made = (w.hub.hub.address.clone(), Address::generate(&w.chain));
    w.game = StandingsClient::new(&w.chain, &w.chain.register(SHIPPED, made));
    keeps_no_longer(w);
}

fn keeps_no_longer(w: World) {
    let room = w.open();
    let lives = || {
        let read = || w.chain.storage().instance().get_ttl();
        w.chain.as_contract(&w.game.address, read)
    };
    w.chain.ledger().with_mut(|l| {
        l.min_persistent_entry_ttl = 518_400;
        l.sequence_number += 400_000;
    });
    let left = lives();
    assert!(left < 518_400 / 2);
    // The operator keeps the hub itself, long before then.
    w.chain.as_contract(&w.hub.hub.address, || {
        w.chain.storage().instance().extend_ttl(518_400, 518_400)
    });
    let is_cheap = || w.chain.cost_estimate().fee().total < 10_000_000;
    assert!(w.commit(room, 1, &w.ranked(&[9; 20]), false));
    assert!(is_cheap());
    assert!(w.commit(room, 2, &w.ranked(&[10; 20]), true));
    assert!(is_cheap());
    assert_eq!(lives(), left);
}

/// Exchange's contract as it is shipped, which renews itself when the hub checks a commit, and a way to commit to it.
struct Market {
    chain: Env,
    hub: TestHub,
    book: Address,
    session: u64,
}

impl Market {
    fn new() -> Self {
        const SHIPPED: &[u8] = include_bytes!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../contracts/stellar/flyby_exchange.wasm"
        ));
        let World { chain, hub, .. } = world();
        chain.ledger().set_timestamp(990);
        let made = (hub.hub.address.clone(), Address::generate(&chain));
        let book = chain.register(SHIPPED, made);
        let app = BytesN::from_array(&chain, &[9; 32]);
        let args = (hub.operator, app).into_val(&chain);
        let session = chain.invoke_contract(&book, &Symbol::new(&chain, "open"), args);
        Self {
            chain,
            hub,
            book,
            session,
        }
    }

    /// Whether Stellar takes the commit after so many trades, and whether it costs no more than an operator pays.
    fn commit(&self, trades: u64, release: bool) -> (bool, bool) {
        let mut state = Bytes::new(&self.chain);
        for number in [990_u64, 940, trades, 980] {
            state.extend_from_array(&number.to_be_bytes());
        }
        for amount in [12_i128, 13, 11, 500, 10, 14, 71, 70, 61, 60] {
            state.extend_from_array(&amount.to_be_bytes());
        }
        let key = Bytes::from_slice(&self.chain, b"market");
        let (hub, session) = (&self.hub, self.session);
        let is_taken = hub.commit(&self.book, &key, session, trades, &state, release, None);
        (is_taken, self.is_cheap())
    }

    fn is_cheap(&self) -> bool {
        self.chain.cost_estimate().fee().total < 10_000_000
    }

    fn pass(&self, days: u32) {
        let sequence = |l: &mut LedgerInfo| l.sequence_number += days * 17_280;
        self.chain.ledger().with_mut(sequence);
        // The operator keeps the hub itself.
        self.chain.as_contract(&self.hub.hub.address, || {
            let store = self.chain.storage().instance();
            store.extend_ttl(518_400, 518_400);
        });
    }

    /// As apps/renew.ts does, from an account of the app's.
    fn renew(&self) {
        let deployer = self.chain.deployer();
        deployer.extend_ttl(self.book.clone(), 518_400, 518_400);
    }
}

/// An operator pays 1 XLM for a commit at most.
#[test]
fn a_contract_that_is_renewed_each_week_costs_a_commit_nothing() {
    let market = Market::new();
    for week in 1..=8 {
        market.pass(7);
        market.renew();
        assert_eq!(market.commit(week, false), (true, true), "week {week}");
    }
    market.pass(7);
    assert_eq!(market.commit(9, true), (true, true));
}

/// Two weeks are left after 16 days, and after 31 Stellar has archived it. It takes the commit then too, at a price.
#[test]
fn one_that_nobody_renews_costs_a_commit_too_much_until_somebody_pays_for_a_call() {
    for days in [16, 31] {
        let market = Market::new();
        market.pass(days);
        assert_eq!(market.commit(1, false), (true, false), "{days} days");

        let market = Market::new();
        market.pass(days);
        // Anybody may ask it, and pays for that.
        let (chain, name) = (&market.chain, Symbol::new(&market.chain, "market"));
        let _: Val = chain.invoke_contract(&market.book, &name, Vec::new(chain));
        assert!(!market.is_cheap());
        assert_eq!(market.commit(1, false), (true, true), "{days} days");
    }
}
