//! Calls contracts back on a timer.
#![cfg_attr(not(feature = "dev"), no_std)]

use flyby_engine::*;
use thruput_sdk::storage::{Deletable, Map, Value};
use thruput_sdk::*;

thruput_sdk::declare_mock_contract!();

const MS: u64 = 1_000_000;

#[thruput_sdk::storage]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Tasks {
    tasks: Map<(ContractAddress, u64), Value<Task>>,
}

impl Tasks {
    /// Exclusive, so one tick cannot run twice in a block.
    fn put(&mut self, app: ContractAddress, tag: u64, task: Option<Task>) {
        let mut slot = self.tasks.at_mut(&(app, tag));
        match &task {
            Some(task) => slot.set_exclusive(task),
            None => slot.delete_exclusive(),
        }
        log_event(&TaskEvent { app, tag, task });
    }
}

#[contract]
impl FlybyTasks for Tasks {
    fn schedule(&mut self, tag: u64, every_ms: u32, times: u32) {
        ensure(every_ms >= 10, TaskError::TooOften);
        let task = Task {
            every_ms,
            left: times,
            due: TimePoint::new(*get_block_timepoint() + every_ms as u64 * MS),
        };
        self.put(get_caller(), tag, (times > 0).then_some(task));
    }

    fn cancel(&mut self, tag: u64) {
        self.put(get_caller(), tag, None);
    }

    fn task(&self, app: &ContractAddress, tag: u64) -> Option<Task> {
        self.tasks.at(&(*app, tag)).try_get().none_if_missing()
    }

    fn run(&mut self, app: &ContractAddress, tag: u64) {
        let mut task = self.task(app, tag).or_throw(TaskError::NoTask);
        let now = *get_block_timepoint();
        ensure(now >= *task.due, TaskError::NotDue);
        let more = FlybyTickClient::new(app).flyby_tick(tag);
        task.left -= 1;
        // Late ticks keep the beat, but missed ones are not made up in a burst.
        task.due = TimePoint::new((*task.due + task.every_ms as u64 * MS).max(now));
        self.put(*app, tag, (more && task.left > 0).then_some(task));
    }
}
