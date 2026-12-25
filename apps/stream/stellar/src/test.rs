use super::*;
use flyby_hub::testutils::TestHub;
use soroban_sdk::testutils::{Address as _, Ledger as _};

const NOW: u64 = 1_000_000;

struct World {
    chain: Env,
    hub: TestHub,
    streams: StreamsClient<'static>,
    payer: Address,
    to: Address,
}

fn world() -> World {
    let chain = Env::default();
    chain.mock_all_auths();
    let hub = TestHub::new(&chain);
    let admin = Address::generate(&chain);
    let streams = chain.register(Streams, (hub.hub.address.clone(), admin));
    let streams = StreamsClient::new(&chain, &streams);
    streams.set_session(&hub.operator, &BytesN::from_array(&chain, &[9; 32]));
    chain.ledger().set_timestamp(NOW);
    World {
        payer: Address::generate(&chain),
        to: Address::generate(&chain),
        chain,
        hub,
        streams,
    }
}

impl World {
    fn open(&self) -> u64 {
        self.streams.open(&self.payer, &self.to, &5, &(NOW + 60))
    }

    fn finish(&self, id: u64, earned: i128) -> bool {
        let session = self.streams.stream(&id).session;
        let (app, key) = (&self.streams.address, &key(&self.chain, id));
        let state = Bytes::from_array(&self.chain, &earned.to_be_bytes());
        self.hub.commit(app, key, session, 1, &state, true, None)
    }
}

#[test]
fn what_was_earned_comes_home_once() {
    let w = world();
    let (first, second) = (w.open(), w.open());
    assert_eq!((first, second), (0, 1));
    assert!(w.finish(first, 300));
    let stream = w.streams.stream(&first);
    assert_eq!((stream.over, stream.earned), (true, Some(300)));
    assert!(!w.finish(first, 1));
    assert!(!w.streams.stream(&second).over);
}

#[test]
fn only_the_payer_opens_and_ends_a_stream() {
    let w = world();
    let id = w.open();
    assert_eq!(w.chain.auths()[0].0, w.payer);
    w.streams.end(&id);
    assert_eq!(w.chain.auths()[0].0, w.payer);
    w.chain.set_auths(&[]);
    assert!(w.streams.try_end(&id).is_err());
    assert!(w
        .streams
        .try_open(&w.payer, &w.to, &5, &(NOW + 60))
        .is_err());
}

#[test]
fn a_silent_session_cannot_keep_a_stream_open() {
    let w = world();
    let id = w.open();
    let ready = w.streams.end(&id);
    assert!(w.streams.try_rollback(&id).is_err());
    w.chain.ledger().set_sequence_number(ready);
    w.streams.rollback(&id);
    let stream = w.streams.stream(&id);
    assert_eq!((stream.over, stream.earned), (true, None));
    assert!(!w.finish(id, 1));
}

#[test]
fn terms_have_to_make_sense() {
    let w = world();
    let open = |per_second: i128, ends: u64| {
        let opened = w.streams.try_open(&w.payer, &w.to, &per_second, &ends);
        opened.err().map(|e| e.unwrap())
    };
    assert_eq!(open(0, NOW + 60), Some(Error::BadRate));
    assert_eq!(open(MOST + 1, NOW + 60), Some(Error::BadRate));
    assert_eq!(open(1, NOW), Some(Error::BadTime));
    assert_eq!(open(1, u64::MAX), Some(Error::BadTime));
    // Longer than three days could outlast the session.
    assert_eq!(open(1, NOW + 259_201), Some(Error::BadTime));
    assert_eq!(open(MOST, NOW + LONGEST), None);
}
