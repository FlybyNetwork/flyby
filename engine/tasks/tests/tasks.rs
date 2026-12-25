use flyby_engine::*;
use flyby_testapp::AppClient;
use thruput_sdk::*;

fn who(name: &str) -> ContractAddress {
    ContractAddress::named(name)
}

struct Chain {
    env: TestEnvironmentHandle,
    start: u64,
}

impl Chain {
    fn new() -> Self {
        let env = TestEnvironment::no_cost();
        flyby_tasks::register_mock_contract(&env).deploy_contract_to(&who("tasks"));
        flyby_testapp::register_mock_contract(&env).deploy_contract_to(&who("app"));
        let now = env
            .transact(|tx| tx.call(&who("anyone")).run(get_block_timepoint))
            .assert_return_as::<TimePoint>();
        let chain = Chain {
            env,
            start: *now + 1_000_000_000,
        };
        chain.at(0);
        chain
    }

    fn at(&self, ms: u64) {
        self.env
            .advance_block_at(TimePoint::new(self.start + ms * 1_000_000));
    }

    fn call<R: xdr::WriteXDR + 'static>(
        &self,
        f: impl FnOnce() -> R + std::panic::UnwindSafe + 'static,
    ) -> TransactResult {
        self.env.transact(|tx| tx.call(&who("anyone")).run(f))
    }

    fn start(&self, tag: u64, every_ms: u32, times: u32) -> TransactResult {
        self.call(move || AppClient::new(&who("app")).start(tag, every_ms, times))
    }

    fn run(&self, tag: u64) -> TransactResult {
        self.call(move || FlybyTasksClient::new(&who("tasks")).run(&who("app"), tag))
    }

    fn task(&self, tag: u64) -> Option<Task> {
        self.call(move || FlybyTasksClient::new(&who("tasks")).task(&who("app"), tag))
            .assert_return_as()
    }

    fn ticks(&self) -> u64 {
        self.call(|| AppClient::new(&who("app")).ticks())
            .assert_return_as()
    }
}

fn fails(result: TransactResult, with: TaskError) {
    assert_eq!(result.assert_abort_as::<TaskError>(), with);
}

#[test]
fn a_task_ticks_on_the_beat_and_ends() {
    let c = Chain::new();
    c.start(0, 100, 2).assert_success();
    c.at(99);
    fails(c.run(0), TaskError::NotDue);
    c.at(130);
    c.run(0).assert_success();
    c.at(199);
    assert_eq!(c.ticks(), 1);
    fails(c.run(0), TaskError::NotDue);
    c.at(200);
    c.run(0).assert_success();
    c.at(300);
    assert_eq!((c.ticks(), c.task(0)), (2, None));
    fails(c.run(0), TaskError::NoTask);
}

#[test]
fn a_tick_runs_once_in_a_block() {
    let c = Chain::new();
    c.start(0, 50, 9).assert_success();
    c.at(50);
    c.run(0).assert_success();
    c.run(0);
    c.at(51);
    assert_eq!(c.ticks(), 1);
}

#[test]
fn missed_ticks_are_not_made_up() {
    let c = Chain::new();
    c.start(0, 100, 50).assert_success();
    c.at(1000);
    c.run(0).assert_success();
    c.at(1001);
    c.run(0).assert_success();
    c.at(1002);
    fails(c.run(0), TaskError::NotDue);
}

#[test]
fn only_the_app_ends_its_task() {
    let c = Chain::new();
    c.start(1, 50, 50).assert_success();
    c.start(7, 50, 50).assert_success();
    c.at(50);
    c.run(1).assert_success();
    c.at(60);
    assert_eq!(c.task(1), None);
    c.call(|| FlybyTasksClient::new(&who("tasks")).cancel(7));
    c.at(70);
    assert!(c.task(7).is_some());
    c.call(|| AppClient::new(&who("app")).stop(7))
        .assert_success();
    c.at(80);
    assert_eq!(c.task(7), None);
    fails(c.start(0, 49, 1), TaskError::TooOften);
    c.start(0, 50, 0).assert_success();
    c.at(90);
    assert_eq!(c.task(0), None);
}
