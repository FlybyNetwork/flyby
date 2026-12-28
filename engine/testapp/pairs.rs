//! For the tests of apps, which take this file in by its path: a dependency would change what their builds are made of.
use thruput_sdk::TransactResult;

pub type Call<G> = (&'static str, fn(&G) -> TransactResult);

/// Puts every two of `calls`, and each with itself, in one block of a new game, where neither sees the other. Whichever the engine
/// refuses is sent again in the next block, as the gateway does. Then `check` looks at the money.
pub fn every_two_in_one_block<G>(
    calls: &[Call<G>],
    start: impl Fn() -> G,
    next_block: impl Fn(&G),
    check: impl Fn(&G),
) {
    for (n, first) in calls.iter().enumerate() {
        for second in &calls[n..] {
            let game = start();
            let ran = [first, second].map(|call| (call, (call.1)(&game).is_success()));
            next_block(&game);
            // Shown if the check fails.
            println!("{} ({}) and {} ({})", first.0, ran[0].1, second.0, ran[1].1);
            for (call, _) in ran.into_iter().filter(|(_, is_in)| !is_in) {
                (call.1)(&game);
                next_block(&game);
            }
            check(&game);
        }
    }
}
