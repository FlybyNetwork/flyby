use flyby_engine::*;
use overgrow::garden::*;
use overgrow::*;
use thruput_sdk::*;

const HOME: StellarAddress = StellarAddress::Contract([7; 32]);
const ROOM: u64 = 1;

fn who(name: &str) -> ContractAddress {
    ContractAddress::named(name)
}

fn port() -> FlybyPortClient {
    FlybyPortClient::new(&who("port"))
}

fn game() -> OvergrowClient {
    OvergrowClient::new(&who("game"))
}

struct Session {
    chain: TestEnvironmentHandle,
    now: std::cell::Cell<u64>,
}

impl Session {
    fn new() -> Self {
        let chain = TestEnvironment::no_cost();
        flyby_port::register_mock_contract(&chain).deploy_contract_to(&who("port"));
        flyby_tasks::register_mock_contract(&chain).deploy_contract_to(&who("tasks"));
        flyby_random::register_mock_contract(&chain).deploy_contract_to(&who("random"));
        overgrow::register_mock_contract(&chain).deploy_contract_to(&who("game"));
        let now = chain
            .transact(|tx| tx.call(&who("anyone")).run(get_block_timepoint))
            .assert_return_as::<TimePoint>();
        let s = Session {
            chain,
            now: std::cell::Cell::new(*now),
        };
        s.run("operator", || {
            port().initialize(&who("operator"));
            FlybyRandomClient::new(&who("random")).initialize([1; 32]);
            game().initialize(&Config {
                port: Address::new(who("port")),
                home: HOME,
                tasks: Address::new(who("tasks")),
                random: Address::new(who("random")),
            });
        })
        .assert_success();
        s.pass(10);
        s
    }

    fn open(state: State) -> Self {
        let s = Self::new();
        s.receive(ROOM, HOME, state).assert_success();
        s.pass(10);
        s
    }

    fn run<R: xdr::WriteXDR + 'static>(
        &self,
        caller: &str,
        f: impl FnOnce() -> R + std::panic::UnwindSafe + 'static,
    ) -> TransactResult {
        self.chain.transact(|tx| tx.call(&who(caller)).run(f))
    }

    fn pass(&self, ms: u64) {
        self.now.set(self.now.get() + ms * 1_000_000);
        self.chain.advance_block_at(TimePoint::new(self.now.get()));
    }

    fn receive(&self, arrival: u64, app: StellarAddress, state: State) -> TransactResult {
        self.run("operator", move || {
            let key = b"room".as_slice().try_into().unwrap();
            let none = [].as_slice().try_into().unwrap();
            port().receive(arrival, &who("game"), &app, key, state, none)
        })
    }

    fn join(&self, player: &str, seat: u32) -> TransactResult {
        self.run(player, move || game().join(seat))
    }

    fn plant(&self, player: &str, seat: u32, cell: u32) -> TransactResult {
        self.run(player, move || game().plant(seat, cell))
    }

    /// One step of growth, in a block of its own.
    fn grow(&self) -> TransactResult {
        let value = [self.board().step as u8; 32];
        let grown = self.run("random", move || {
            FlybyRandomAppClient::new(&who("game")).flyby_random(ROOM, value)
        });
        self.pass(BEAT_MS as u64);
        grown
    }

    fn grow_to(&self, step: u32) -> TransactResult {
        loop {
            let grown = self.grow();
            if self.board().step == step {
                return grown;
            }
        }
    }

    fn board(&self) -> Board {
        self.run("anyone", || game().board()).assert_return_as()
    }

    fn size(&self, seat: u8) -> usize {
        let board = self.board();
        let mine = |cell: &&u8| **cell == seat + 1;
        board.cells.as_slice().iter().filter(mine).count()
    }

    fn standings(&self) -> Vec<Winner> {
        self.run("anyone", || game().standings()).assert_return_as()
    }

    fn players(&self) -> Vec<Option<ContractAddress>> {
        self.run("anyone", || game().players()).assert_return_as()
    }
}

fn nothing() -> State {
    [].as_slice().try_into().unwrap()
}

fn fails(result: TransactResult, with: OvergrowError) {
    assert_eq!(result.assert_abort_as::<OvergrowError>(), with);
}

fn commits(result: &TransactResult) -> Vec<(State, bool)> {
    let events = result.filter_events::<CommitEvent>(&who("port"));
    let sent = events.iter().map(|e| e.payload());
    sent.map(|c| (c.state.as_slice().try_into().unwrap(), c.release))
        .collect()
}

#[test]
fn the_biggest_plant_wins_the_round_and_stellar_hears_of_it() {
    let s = Session::open(nothing());
    s.join("alice", 0).assert_success();
    s.pass(10);
    s.join("bob", 5).assert_success();
    s.pass(10);
    s.plant("alice", 0, 100).assert_success();
    s.pass(10);
    s.grow();
    assert!(s.size(0) >= 9);
    let last = s.grow_to(ROUND);
    let committed = commits(&last);
    assert_eq!(committed.len(), 1);
    let mut state = who("alice").as_slice().to_vec();
    state.extend([0, 0, 0, 1]);
    assert_eq!(committed[0].0.as_slice(), state);
    assert!(!committed[0].1);

    let cells = s.board().cells;
    assert!(commits(&s.grow()).is_empty());
    assert_eq!(s.board().cells, cells, "the garden rests");
    fails(s.plant("alice", 0, 5), OvergrowError::RoundOver);
    s.grow_to(0);
    assert_eq!((s.board().round, s.size(0)), (2, 0));
}

#[test]
fn full_standings_make_room_only_for_a_better_player() {
    let name = |n: u32| who(&format!("winner {n}"));
    let mut state = Vec::new();
    for n in 0..20 {
        state.extend(name(n).as_slice());
        state.extend((21 - n).to_be_bytes());
    }
    let s = Session::open(state.as_slice().try_into().unwrap());
    s.join("alice", 0).assert_success();
    s.pass(10);
    s.join("bob", 5).assert_success();
    for wins in 1..=3 {
        s.pass(3000);
        s.plant("alice", 0, 100).assert_success();
        s.pass(10);
        s.grow_to(ROUND);
        let last = s.standings().pop().unwrap();
        assert_eq!(s.standings().len(), 20);
        if wins < 3 {
            assert_eq!((last.player, last.wins), (name(19), 2));
            s.grow_to(0);
        } else {
            assert!(s.standings().iter().all(|w| w.player != name(19)));
            assert_eq!((last.player, last.wins), (who("alice"), 3));
        }
    }
}

#[test]
fn a_winner_from_an_earlier_session_keeps_their_count() {
    let mut state = who("bob").as_slice().to_vec();
    state.extend([0, 0, 0, 3]);
    let s = Session::open(state.as_slice().try_into().unwrap());
    s.join("bob", 0).assert_success();
    s.pass(3000);
    s.plant("bob", 0, 100).assert_success();
    s.pass(10);
    s.grow_to(ROUND);
    assert_eq!(s.standings()[0].wins, 4);
}

#[test]
fn a_round_nobody_won_is_not_committed() {
    let s = Session::open(nothing());
    s.join("alice", 0).assert_success();
    s.pass(10);
    assert!(commits(&s.grow_to(ROUND)).is_empty());
    assert!(s.standings().is_empty());
}

#[test]
fn seeds_belong_to_their_seat_and_take_time() {
    let s = Session::open(nothing());
    fails(s.plant("alice", 0, 1), OvergrowError::NotAllowed);
    s.join("alice", 0).assert_success();
    s.pass(10);
    fails(s.join("bob", 0), OvergrowError::SeatTaken);
    fails(s.join("bob", 8), OvergrowError::SeatTaken);
    fails(s.join("alice", 1), OvergrowError::AlreadySeated);
    fails(s.plant("bob", 0, 1), OvergrowError::NotAllowed);
    fails(s.plant("alice", 0, 576), OvergrowError::OutsideGarden);
    s.plant("alice", 0, 575).assert_success();
    s.pass(SEED_MS - 1);
    fails(s.plant("alice", 0, 1), OvergrowError::TooSoon);
    s.pass(1);
    // The first one is still waiting for the garden to grow.
    fails(s.plant("alice", 0, 1), OvergrowError::TooSoon);
    s.grow();
    s.plant("alice", 0, 1).assert_success();
}

#[test]
fn a_player_cannot_take_two_seats_in_one_block() {
    let s = Session::open(nothing());
    s.run("anyone", || game().wake()).assert_success();
    s.pass(10);
    s.join("alice", 0).assert_success();
    s.join("bob", 1).assert_success();
    assert!(!s.join("alice", 2).is_success());
    s.pass(10);
    let alice = |p: &&Option<ContractAddress>| **p == Some(who("alice"));
    assert_eq!(s.players().iter().filter(alice).count(), 1);
}

#[test]
fn a_seed_that_misses_the_last_step_is_not_kept_for_the_next_round() {
    let s = Session::open(nothing());
    s.join("alice", 0).assert_success();
    s.pass(10);
    s.grow_to(ROUND - 1);
    // In the block of the last step, which reads the board from before it.
    s.plant("alice", 0, 300).assert_success();
    s.grow();
    assert_eq!((s.board().step, s.size(0)), (ROUND, 0));
    s.grow_to(1);
    assert_eq!((s.board().round, s.size(0)), (2, 0));
}

#[test]
fn a_player_who_sits_a_round_out_loses_the_seat() {
    let s = Session::open(nothing());
    s.join("alice", 0).assert_success();
    s.pass(10);
    s.join("bob", 1).assert_success();
    s.pass(10);
    s.grow_to(0);
    assert_eq!(s.players()[..2], [Some(who("alice")), Some(who("bob"))]);
    s.plant("alice", 0, 300).assert_success();
    s.grow_to(0);
    assert_eq!(s.players()[..2], [Some(who("alice")), None]);
    s.join("carol", 1).assert_success();
    s.pass(10);
    s.plant("carol", 1, 40).assert_success();
    s.pass(10);
    s.grow();
    assert!(s.size(1) >= 9);
}

#[test]
fn the_timer_drives_growth_and_stops_when_nobody_plays() {
    let s = Session::open(nothing());
    s.join("alice", 0).assert_success();
    s.pass(10);
    s.run("anyone", || game().wake()).assert_success();
    // Waking it again must not put the next tick off.
    s.pass(BEAT_MS as u64 / 2);
    s.run("anyone", || game().wake()).assert_success();
    s.pass(BEAT_MS as u64 / 2);
    let tick = || {
        let r = s.run("anyone", || {
            FlybyTasksClient::new(&who("tasks")).run(&who("game"), ROOM)
        });
        let asked = r.filter_events::<RandomRequestEvent>(&who("random")).len();
        r.assert_success();
        s.pass(BEAT_MS as u64);
        asked
    };
    assert_eq!(tick(), 1);
    assert_eq!(tick(), 0, "one value at a time");
    s.pass(10);
    s.grow_to(0);
    s.grow_to(0);
    assert_eq!(s.players()[0], None);
    assert_eq!(tick(), 0);
    s.pass(10);
    let task = s.run("anyone", || {
        FlybyTasksClient::new(&who("tasks")).task(&who("game"), ROOM)
    });
    assert_eq!(task.assert_return_as::<Option<Task>>(), None);
}

#[test]
fn a_seat_is_not_taken_without_the_timer_that_frees_it() {
    let s = Session::open(nothing());
    for seat in 0..s.players().len() as u32 {
        s.join(&format!("p{seat}"), seat).assert_success();
        s.pass(10);
    }
    let task = s.run("anyone", || {
        FlybyTasksClient::new(&who("tasks")).task(&who("game"), ROOM)
    });
    assert!(task.assert_return_as::<Option<Task>>().is_some());
}

#[test]
fn a_timer_the_operator_gave_up_on_can_be_set_again() {
    let s = Session::open(nothing());
    s.join("alice", 0).assert_success();
    s.pass(10);
    let wake = || {
        s.run("anyone", || game().wake()).assert_success();
        s.pass(10);
        let task = s.run("anyone", || {
            FlybyTasksClient::new(&who("tasks")).task(&who("game"), ROOM)
        });
        *task.assert_return_as::<Option<Task>>().unwrap().due
    };
    let due = wake();
    s.pass(GIVEN_UP_MS);
    assert_eq!(wake(), due, "only late");
    s.pass(BEAT_MS as u64);
    assert!(wake() > due + GIVEN_UP_MS * 1_000_000);
}

#[test]
fn the_room_comes_with_its_standings_and_goes_home_with_them() {
    let mut state = who("bob").as_slice().to_vec();
    state.extend([0, 0, 0, 3]);
    let state: State = state.as_slice().try_into().unwrap();
    let s = Session::open(state.clone());
    let bob = Winner {
        player: who("bob"),
        wins: 3,
    };
    assert_eq!(s.standings(), [bob]);
    fails(s.receive(2, HOME, nothing()), OvergrowError::WrongRoom);
    let release = || FlybyAppClient::new(&who("game")).flyby_release(ROOM);
    fails(s.run("alice", release), OvergrowError::NotAllowed);
    let sent = commits(&s.run("operator", release));
    assert_eq!(sent, [(state.clone(), true)]);
    s.pass(10);
    fails(s.join("alice", 0), OvergrowError::WrongRoom);
    s.receive(2, HOME, state).assert_success();
}

#[test]
fn a_reopened_room_does_not_wait_for_the_old_rooms_value() {
    let s = Session::open(nothing());
    s.join("alice", 0).assert_success();
    s.pass(10);
    let tick = |room| {
        let r = s.run("tasks", move || {
            FlybyTickClient::new(&who("game")).flyby_tick(room)
        });
        s.pass(10);
        r.filter_events::<RandomRequestEvent>(&who("random")).len()
    };
    assert_eq!(tick(ROOM), 1);
    s.run("operator", || {
        FlybyAppClient::new(&who("game")).flyby_release(ROOM)
    })
    .assert_success();
    s.pass(10);
    s.receive(2, HOME, nothing()).assert_success();
    s.pass(10);
    assert_eq!(tick(ROOM), 0);
    assert_eq!(tick(2), 1);
}

#[test]
fn strangers_cannot_open_grow_or_tick() {
    let s = Session::new();
    let stranger = StellarAddress::Contract([9; 32]);
    fails(s.receive(1, stranger, nothing()), OvergrowError::Stranger);
    let odd = [1].as_slice().try_into().unwrap();
    fails(s.receive(1, HOME, odd), OvergrowError::BadState);
    let grow = || FlybyRandomAppClient::new(&who("game")).flyby_random(ROOM, [1; 32]);
    let tick = || FlybyTickClient::new(&who("game")).flyby_tick(ROOM);
    fails(s.run("operator", grow), OvergrowError::NotAllowed);
    fails(s.run("operator", tick), OvergrowError::NotAllowed);
    let forged = || {
        let key = b"record".as_slice().try_into().unwrap();
        let (state, data) = ([].as_slice().try_into().unwrap(), [].as_slice().try_into().unwrap());
        FlybyAppClient::new(&who("game")).flyby_receive(ROOM, &HOME, key, state, data)
    };
    fails(s.run("operator", forged), OvergrowError::NotAllowed);
}

fn cells(garden: &Garden, seat: usize) -> Vec<(usize, usize)> {
    let mine = (0..CELLS).filter(|cell| garden[*cell] == seat as u8 + 1);
    mine.map(|cell| (cell % SIDE, cell / SIDE)).collect()
}

#[test]
fn a_seed_takes_its_cell_and_the_eight_around_it() {
    let square = |x: std::ops::Range<usize>, y: std::ops::Range<usize>| -> Vec<_> {
        y.flat_map(|y| x.clone().map(move |x| (x, y))).collect()
    };
    let last = SIDE - 1;
    for (x, y, taken) in [
        (5, 9, square(4..7, 8..11)),
        (0, 0, square(0..2, 0..2)),
        (last, 3, square(last - 1..SIDE, 2..5)),
        (4, last, square(3..6, last - 1..SIDE)),
    ] {
        let mut garden = [0; CELLS];
        plant(&mut garden, y * SIDE + x, 2);
        assert_eq!(cells(&garden, 2), taken, "{x} {y}");
    }
}

#[test]
fn a_plant_grows_only_next_to_itself_and_over_the_weaker() {
    let near = |a: (usize, usize), b: (usize, usize)| a != b && a.0.abs_diff(b.0) < 2 && a.1.abs_diff(b.1) < 2;
    let mut garden = [0; CELLS];
    plant(&mut garden, 10 * SIDE + 10, 0);
    plant(&mut garden, 10 * SIDE + 13, 1);
    let (mut spread, mut fought) = (0, 0);
    for step in 0..60u8 {
        let next = grow(&garden, &[step.wrapping_mul(37) + 1; 32]);
        for cell in (0..CELLS).filter(|cell| next[*cell] != garden[*cell]) {
            let at = (cell % SIDE, cell / SIDE);
            let count = |who: u8| cells(&garden, who as usize - 1).into_iter().filter(|c| near(*c, at)).count();
            assert!(count(next[cell]) > 0, "{at:?} came from nowhere");
            if garden[cell] == 0 {
                spread += 1;
            } else {
                fought += 1;
                assert!(count(next[cell]) > count(garden[cell]), "{at:?} fell to the weaker");
            }
        }
        garden = next;
    }
    assert!(spread > 200 && fought > 5, "{spread} {fought}");
}
