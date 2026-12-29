extern crate std;

#[path = "every.rs"]
mod every;

use crate::record;
use every::{Every, Inner, BYTES};
use soroban_sdk::{
    xdr::{FromXdr, ToXdr},
    Address, Bytes, BytesN, Env,
};

#[test]
fn a_record_is_the_same_bytes_as_on_the_session() {
    let chain = Env::default();
    let address = |xdr: &[u8]| Address::from_xdr(&chain, &Bytes::from_slice(&chain, xdr)).unwrap();
    let every = Every {
        a: 1,
        b: -2,
        c: 3,
        d: -4,
        e: 5,
        f: -6,
        g: true,
        account: address(&BYTES[57..101]),
        contract: address(&BYTES[101..141]),
        h: BytesN::from_array(&chain, &[9; 3]),
        inner: Inner { last: 10 },
    };
    assert_eq!(every.account.clone().to_xdr(&chain).len(), 44);
    assert_eq!(every.to_state(&chain), Bytes::from_array(&chain, &BYTES));
    let read = |bytes: &[u8]| Every::from_state(&Bytes::from_slice(&chain, bytes));
    assert_eq!(read(&BYTES), Some(every));
    assert_eq!(read(&BYTES[1..]), None);
    for (at, wrong) in [(56, 2), (60, 1), (108, 9)] {
        let mut bytes = BYTES;
        bytes[at] = wrong;
        assert_eq!(read(&bytes), None);
    }
}
