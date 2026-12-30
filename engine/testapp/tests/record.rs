//! A record of the largest size that `record!` takes.
use flyby_engine::{Data, record};
use thruput_sdk::encode_xdr;

record! {
    pub struct Full {
        pub numbers: Numbers,
        pub bytes: BytesN<512>,
    }
    pub struct Numbers {
        pub a: BytesN<252>,
        pub b: u32,
    }
}

#[test]
fn the_largest_record_fits_a_commit_an_action_and_an_answer() {
    let full = Full {
        numbers: Numbers { a: [1; 252], b: 2 },
        bytes: [3; 512],
    };
    let state = full.to_state();
    assert_eq!(state.as_slice().len(), 768);
    assert!(Data::try_from(state.as_slice()).is_ok());
    assert_eq!(Full::from_state(&state), Some(full.clone()));
    let answer = encode_xdr(&Some(full)).ok().unwrap().len();
    assert!(answer <= 1020, "{answer}");
}
