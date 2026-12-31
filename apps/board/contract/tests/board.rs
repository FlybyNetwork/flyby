use ::board::record::Rounds;
use ::board::*;
use flyby_engine::*;
use thruput_sdk::*;

const HOME: StellarAddress = StellarAddress::Contract([7; 32]);
/// The first thing to arrive from Stellar in these tests.
const ID: u64 = 1;

fn who(name: &str) -> ContractAddress {
    ContractAddress::named(name)
}

fn port() -> FlybyPortClient {
    FlybyPortClient::new(&who("port"))
}

fn board() -> BoardClient {
    BoardClient::new(&who("board"))
}

fn won(red: u32, blue: u32, even: u32) -> Rounds {
    Rounds { red, blue, even }
}

struct Game {
    env: TestEnvironmentHandle,
    start: u64,
}

impl Game {
    /// The board is here at 0 ms, and nobody has pressed yet.
    fn new() -> Self {
        let env = TestEnvironment::no_cost();
        if std::env::var("BUILT").is_ok() {
            // What is shipped, with the gas and the memory that it takes.
            for (file, at) in [
                ("flyby_port", "port"),
                ("flyby_tasks", "tasks"),
                ("board", "board"),
            ] {
                let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../contracts/engine");
                let contract = load_rv32_contract(format!("{folder}/{file}.rv32a"));
                env.setup_create_contract(&contract);
                env.setup_create_deployment(&who(at), &contract);
            }
        } else {
            flyby_port::register_mock_contract(&env).deploy_contract_to(&who("port"));
            flyby_tasks::register_mock_contract(&env).deploy_contract_to(&who("tasks"));
            ::board::register_mock_contract(&env).deploy_contract_to(&who("board"));
        }
        for name in ["operator", "alice", "bob", "port", "tasks", "board"] {
            env.setup_grant_storage_tokens(&who(name), 1_000_000_000);
        }
        // Not by the real clock, as a busy machine is slow.
        env.set_block_time_step(Some(TimeSpan::new(1_000_000)));
        let mut g = Game { env, start: 0 };
        g.run("operator", || {
            port().initialize(&who("operator"));
            board().initialize(&Config {
                port: Address::new(who("port")),
                home: HOME,
                tasks: Address::new(who("tasks")),
            });
        })
        .assert_success();
        g.env.advance_block();
        let now = g.run("operator", get_block_timepoint);
        g.start = *now.assert_return_as::<TimePoint>() + 1_000_000_000;
        g.at(0);
        g.receive(ID, HOME, won(0, 0, 0).to_state())
            .assert_success();
        g.env.advance_block();
        g
    }

    /// Runs `f` as `caller` in the current block.
    fn run<R: xdr::WriteXDR + 'static>(
        &self,
        caller: &str,
        f: impl FnOnce() -> R + std::panic::UnwindSafe + 'static,
    ) -> TransactResult {
        self.env.transact(|tx| tx.call(&who(caller)).run(f))
    }

    fn at(&self, ms: u64) {
        let time = TimePoint::new(self.start + ms * 1_000_000);
        self.env.advance_block_at(time);
    }

    fn receive(&self, id: u64, app: StellarAddress, state: State) -> TransactResult {
        self.run("operator", move || {
            let key = b"board".as_slice().try_into().unwrap();
            let empty: [u8; 0] = [];
            let data = empty.as_slice().try_into().unwrap();
            port().receive(id, &who("board"), &app, key, state, data)
        })
    }

    fn press(&self, name: &str, round: u32, blue: bool) -> TransactResult {
        self.run(name, move || board().press(ID, round, blue))
    }

    /// The first one has a block to itself, as it may start the round.
    fn presses(&self, round: u32, blue: bool, times: u32) {
        for n in 0..times {
            self.press("alice", round, blue).assert_success();
            if n == 0 {
                self.env.advance_block();
            }
        }
        self.env.advance_block();
    }

    /// The timer, in the first block from `ms` on.
    fn tick(&self, ms: u64) -> TransactResult {
        self.at(ms);
        self.try_tick()
    }

    fn try_tick(&self) -> TransactResult {
        self.run("operator", || {
            FlybyTasksClient::new(&who("tasks")).run(&who("board"), ID)
        })
    }

    fn has_timer(&self) -> bool {
        let task = self.run("operator", || {
            let tasks = FlybyTasksClient::new(&who("tasks"));
            tasks.task(&who("board"), ID).is_some()
        });
        task.assert_return_as()
    }

    fn view(&self) -> View {
        self.run("bob", || board().board(ID))
            .assert_return_as::<Option<View>>()
            .unwrap()
    }

    fn close(&self) -> TransactResult {
        self.run("operator", || {
            FlybyAppClient::new(&who("board")).flyby_release(ID)
        })
    }
}

/// What a call sent to Stellar, and whether the record went home with it.
fn sent(result: &TransactResult) -> Vec<(Rounds, bool)> {
    let events = result.filter_events::<CommitEvent>(&who("port"));
    let sent = events.iter().map(|e| {
        let commit = e.payload();
        let rounds = Rounds::from_state_bytes(commit.state.as_slice());
        (rounds.unwrap(), commit.release)
    });
    sent.collect()
}

/// Whether pages are told to read again.
fn is_told(result: &TransactResult) -> bool {
    !result.filter_events::<ChangedEvent>(&who("board")).is_empty()
}

fn fails(result: TransactResult, with: BoardError) {
    assert_eq!(result.assert_abort_as::<BoardError>(), with);
}

const ROUND: u64 = ROUND_MS;
const BEAT: u64 = BEAT_MS as u64;

#[test]
fn a_side_that_is_far_enough_ahead_wins_and_stellar_gets_it() {
    let g = Game::new();
    assert_eq!((g.view().round, g.view().lead), (1, LEAD));
    assert!(g.view().ms_left.is_none() && !g.has_timer());
    g.presses(1, false, 2);
    g.presses(1, true, LEAD + 1);
    assert_eq!((g.view().red, g.view().blue), (2, LEAD + 1));
    let early = g.tick(1_000);
    assert!(sent(&early).is_empty() && g.has_timer());
    g.env.advance_block();
    g.presses(1, true, 1);
    let ended = g.tick(2_000);
    assert_eq!(sent(&ended), [(won(0, 1, 0), false)]);
    g.env.advance_block();
    let view = g.view();
    assert_eq!((view.round, view.red, view.blue), (2, 0, 0));
    assert_eq!((view.red_rounds, view.blue_rounds), (0, 1));
    // Nothing is left to do until somebody presses.
    assert!(view.ms_left.is_none() && !g.has_timer());
}

#[test]
fn a_round_ends_when_its_time_is_up_also_with_nobody_ahead() {
    let g = Game::new();
    g.at(1_000);
    g.press("alice", 1, false).assert_success();
    g.at(11_000);
    assert_eq!(g.view().ms_left, Some(ROUND - 10_000));
    assert!(sent(&g.tick(ROUND)).is_empty());
    assert_eq!(sent(&g.tick(1_000 + ROUND)), [(won(1, 0, 0), false)]);
    g.at(40_000);
    g.press("alice", 2, false).assert_success();
    g.env.advance_block();
    g.press("bob", 2, true).assert_success();
    assert_eq!(sent(&g.tick(40_000 + ROUND)), [(won(1, 0, 1), false)]);
    g.env.advance_block();
    assert_eq!(g.view().round, 3);
}

#[test]
fn a_press_that_comes_too_late_counts_for_nothing() {
    let g = Game::new();
    g.presses(1, true, LEAD);
    // The round is won, but its timer hasn't come yet.
    g.presses(1, false, 1);
    assert_eq!((g.view().red, g.view().blue), (0, LEAD));
    g.tick(1_000).assert_success();
    g.env.advance_block();
    g.presses(1, true, 1);
    assert_eq!((g.view().round, g.view().blue), (2, 0));
    assert!(g.view().ms_left.is_none());
    g.at(10_000);
    g.press("alice", 2, true).assert_success();
    g.at(10_000 + ROUND);
    g.press("bob", 2, false).assert_success();
    g.env.advance_block();
    assert_eq!((g.view().red, g.view().blue), (0, 1));
}

#[test]
fn everybody_may_press_in_one_block_and_a_round_begins_once() {
    let g = Game::new();
    g.press("alice", 1, false).assert_success();
    // Another first press in the same block has to run again, in a later one.
    assert!(!g.press("bob", 1, true).is_success());
    g.env.advance_block();
    for _ in 0..5 {
        g.press("alice", 1, false).assert_success();
        g.press("bob", 1, true).assert_success();
    }
    g.env.advance_block();
    assert_eq!((g.view().red, g.view().blue), (6, 5));
}

#[test]
fn a_press_in_the_block_that_ends_a_round_is_not_in_the_next_one() {
    let g = Game::new();
    g.presses(1, true, LEAD);
    g.at(1_000);
    g.press("bob", 1, true).assert_success();
    g.try_tick().assert_success();
    g.press("bob", 1, false).assert_success();
    g.env.advance_block();
    assert_eq!((g.view().round, g.view().blue), (2, 0));
}

#[test]
fn commits_keep_their_distance_and_the_timer_sends_what_had_to_wait() {
    let g = Game::new();
    g.presses(1, true, LEAD);
    assert_eq!(sent(&g.tick(1_000)).len(), 1);
    g.env.advance_block();
    g.presses(2, false, LEAD);
    // Too soon after the last one, so the timer goes on although no round is on.
    assert!(sent(&g.tick(2_000)).is_empty());
    g.env.advance_block();
    assert_eq!((g.view().round, g.view().red_rounds), (3, 1));
    assert!(g.view().ms_left.is_none() && g.has_timer());
    assert!(sent(&g.tick(1_000 + SAVE_MS - BEAT)).is_empty());
    let late = g.tick(1_000 + SAVE_MS);
    assert_eq!(sent(&late), [(won(1, 1, 0), false)]);
    g.env.advance_block();
    assert!(!g.has_timer());
}

#[test]
fn a_press_starts_a_timer_that_was_lost() {
    let g = Game::new();
    g.press("alice", 1, true).assert_success();
    g.at(ROUND - 1_000);
    let due = |g: &Game| {
        let tasks = FlybyTasksClient::new(&who("tasks"));
        let task = g.run("operator", move || {
            tasks.task(&who("board"), ID).unwrap().due
        });
        *task.assert_return_as::<TimePoint>()
    };
    let before = due(&g);
    g.press("bob", 1, true).assert_success();
    g.at(ROUND + 1_000);
    assert_eq!(due(&g), before);
    g.press("bob", 1, true).assert_success();
    g.env.advance_block();
    assert!(due(&g) > before);
    assert_eq!(
        sent(&g.tick(ROUND + 1_000 + BEAT)),
        [(won(0, 1, 0), false)]
    );
}

#[test]
fn a_crowd_that_presses_on_does_not_hold_up_a_timer_that_was_late() {
    let g = Game::new();
    g.press("alice", 1, true).assert_success();
    let late = ROUND + 60_000;
    g.at(late);
    g.press("bob", 1, true).assert_success();
    for ms in (100..BEAT).step_by(100) {
        g.at(late + ms);
        g.press("bob", 1, true).assert_success();
    }
    assert_eq!(sent(&g.tick(late + BEAT)), [(won(0, 1, 0), false)]);
}

#[test]
fn a_round_that_is_over_goes_home_also_if_the_timer_has_not_come_yet() {
    let g = Game::new();
    g.presses(1, true, LEAD);
    assert_eq!(sent(&g.close()), [(won(0, 1, 0), true)]);
    let g = Game::new();
    g.press("alice", 1, false).assert_success();
    g.at(ROUND + 1_000);
    assert_eq!(sent(&g.close()), [(won(1, 0, 0), true)]);
}

#[test]
fn it_goes_home_while_people_press_but_not_in_a_block_that_ends_a_round() {
    let g = Game::new();
    g.presses(1, true, 2);
    g.press("alice", 1, true).assert_success();
    let home = g.close();
    assert!(is_told(&home), "pages read again and see that it has gone");
    home.assert_success();
    assert_eq!(sent(&home), [(won(0, 0, 0), true)]);
    let g = Game::new();
    g.presses(1, true, LEAD);
    assert_eq!(sent(&g.tick(1_000)), [(won(0, 1, 0), false)]);
    assert!(!g.close().is_success());
    g.env.advance_block();
    assert_eq!(sent(&g.close()), [(won(0, 1, 0), true)]);
}

#[test]
fn it_goes_home_with_every_round_that_has_ended() {
    let g = Game::new();
    g.presses(1, true, LEAD);
    g.tick(1_000).assert_success();
    g.env.advance_block();
    g.presses(2, true, LEAD);
    g.tick(2_000).assert_success();
    g.env.advance_block();
    g.presses(3, false, 1);
    assert_eq!(sent(&g.close()), [(won(0, 2, 0), true)]);
    g.env.advance_block();
    let gone = g.run("bob", || board().board(ID));
    assert!(gone.assert_return_as::<Option<View>>().is_none());
    fails(g.press("alice", 3, true), BoardError::NotHere);
    // Its timer comes once more, and ends.
    g.tick(3_000).assert_success();
    g.env.advance_block();
    assert!(!g.has_timer());
}

#[test]
fn only_the_right_caller_gets_through() {
    let g = Game::new();
    let release = || FlybyAppClient::new(&who("board")).flyby_release(ID);
    fails(g.run("alice", release), BoardError::NotAllowed);
    let tick = || FlybyTickClient::new(&who("board")).flyby_tick(ID);
    fails(g.run("operator", tick), BoardError::NotAllowed);
    let receive = || {
        let key = b"board".as_slice().try_into().unwrap();
        let data = [0u8; 0].as_slice().try_into().unwrap();
        FlybyAppClient::new(&who("board")).flyby_receive(
            9,
            &HOME,
            key,
            won(9, 0, 0).to_state(),
            data,
        )
    };
    fails(g.run("alice", receive), BoardError::NotAllowed);
    let stranger = StellarAddress::Contract([9; 32]);
    let theirs = g.receive(ID + 1, stranger, won(9, 0, 0).to_state());
    fails(theirs, BoardError::Stranger);
    fails(g.receive(ID + 1, HOME, State::default()), BoardError::BadState);
    let again = || {
        board().initialize(&Config {
            port: Address::new(who("alice")),
            home: HOME,
            tasks: Address::new(who("alice")),
        })
    };
    fails(g.run("alice", again), BoardError::AlreadyInitialized);
}
