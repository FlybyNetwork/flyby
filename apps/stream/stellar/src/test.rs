use super::*;
use flyby_hub::testutils::TestHub;
use soroban_sdk::testutils::{Address as _, Ledger as _};

struct World {
    chain: Env,
    hub: TestHub,
    from: BytesN<32>,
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
    World {
        payer: Address::generate(&chain),
        to: Address::generate(&chain),
        from: BytesN::from_array(&chain, &[5; 32]),
        chain,
        hub,
        streams,
    }
}

impl World {
    fn open(&self) -> u64 {
        self.streams
            .open(&self.payer, &self.to, &5, &60, &self.from)
    }

    fn stream(&self, id: u64) -> Stream {
        self.streams.stream(&self.payer, &id)
    }

    fn finish(&self, id: u64, earned: i128) -> bool {
        let session = self.stream(id).session;
        let (app, key) = (&self.streams.address, &key(&self.chain, &self.payer, id));
        let state = Bytes::from_array(&self.chain, &earned.to_be_bytes());
        self.hub.commit(app, key, session, 1, &state, true, None)
    }

    /// Opens one, ends it `after` so many seconds with `earned`, and says whether that broke its terms.
    fn breaks(&self, (per_second, time): (i128, u64), after: u64, earned: i128) -> bool {
        let id = self
            .streams
            .open(&self.payer, &self.to, &per_second, &time, &self.from);
        let now = self.chain.ledger().timestamp();
        self.chain.ledger().set_timestamp(now + after);
        assert!(self.finish(id, earned));
        let stream = self.stream(id);
        assert_eq!((stream.over, stream.earned), (true, Some(earned)));
        stream.broke
    }

    /// Commits `state` without a release, then takes the stream back.
    fn roll_back(&self, state: &[u8]) -> Stream {
        let id = self.open();
        let session = self.stream(id).session;
        let (app, key) = (&self.streams.address, &key(&self.chain, &self.payer, id));
        let state = Bytes::from_slice(&self.chain, state);
        assert!(self.hub.commit(app, key, session, 1, &state, false, None));
        // The hub gives nothing back before its time, whatever the state is.
        let ready = self.streams.end(&self.payer, &id);
        assert!(self.streams.try_rollback(&self.payer, &id).is_err());
        self.chain.ledger().set_sequence_number(ready);
        self.streams.rollback(&self.payer, &id);
        assert!(self.streams.try_rollback(&self.payer, &id).is_err());
        assert!(!self.finish(id, 1));
        self.stream(id)
    }
}

#[test]
fn what_the_session_says_was_earned_is_held_against_the_signed_terms() {
    let w = world();
    // However long after its end the session says so.
    for after in [600, 605, 86_400] {
        assert!(!w.breaks((5, 600), after, 3000));
        assert!(w.breaks((5, 600), after, 3001));
    }
    // One that ends early had less time, give or take two minutes between the clocks.
    for after in [0, 5, 60] {
        let most = 5 * (i128::from(after) + 120);
        assert!(!w.breaks((5, 600), after, most), "{after}");
        assert!(w.breaks((5, 600), after, most + 1), "{after}");
    }
    assert!(w.breaks((5, 60), 0, 301), "never more than its time");
    for odd in [-1, i128::MIN, i128::MAX] {
        assert!(w.breaks((5, 600), 600, odd));
    }
    assert!(!w.breaks((MOST, LONGEST), LONGEST, MOST));
}

#[test]
fn one_that_broke_its_terms_keeps_no_other_from_coming_home() {
    let w = world();
    let honest = w.open();
    assert!(w.breaks((5, 60), 60, 301));
    assert!(w.finish(honest, 300));
    assert!(!w.stream(honest).broke);
    let stream = w.roll_back(&301_i128.to_be_bytes());
    assert_eq!((stream.earned, stream.broke), (Some(301), true));
    let stream = w.roll_back(&[]);
    assert_eq!((stream.earned, stream.broke), (None, false));
}

#[test]
fn what_was_earned_comes_home_once() {
    let w = world();
    let (first, second) = (w.open(), w.open());
    assert_eq!((first, second), (0, 1));
    assert!(w.finish(first, 300));
    let stream = w.stream(first);
    assert_eq!((stream.over, stream.earned), (true, Some(300)));
    assert!(!w.finish(first, 1));
    assert!(!w.stream(second).over);
}

#[test]
fn each_payer_counts_their_own_streams() {
    let mut w = world();
    let first = w.open();
    let second = w.open();
    assert!(w.finish(second, 7));
    let one = core::mem::replace(&mut w.payer, Address::generate(&w.chain));
    assert_eq!(w.streams.streams(&w.payer), 0);
    // Whatever another payer opened meanwhile, this one's number and record stay as they were expected.
    assert_eq!((w.open(), w.streams.streams(&one)), (first, 2));
    assert!(w.finish(first, 300));
    assert_eq!(w.stream(first).earned, Some(300));
    let of_one = w.streams.stream(&one, &first);
    assert_eq!((of_one.payer, of_one.over), (one.clone(), false));
    assert_eq!(w.streams.stream(&one, &second).earned, Some(7));
    // Nobody ends what is not theirs by naming its number.
    assert!(w.streams.try_end(&w.payer, &second).is_err());
}

#[test]
fn only_the_payer_opens_and_ends_a_stream() {
    let w = world();
    let id = w.open();
    assert_eq!(w.chain.auths()[0].0, w.payer);
    w.streams.end(&w.payer, &id);
    assert_eq!(w.chain.auths()[0].0, w.payer);
    w.chain.set_auths(&[]);
    assert!(w.streams.try_end(&w.payer, &id).is_err());
    assert!(w
        .streams
        .try_open(&w.payer, &w.to, &5, &60, &w.from)
        .is_err());
}

#[test]
fn a_silent_session_cannot_keep_a_stream_open() {
    let w = world();
    let id = w.open();
    let ready = w.streams.end(&w.payer, &id);
    assert!(w.streams.try_rollback(&w.payer, &id).is_err());
    w.chain.ledger().set_sequence_number(ready);
    w.streams.rollback(&w.payer, &id);
    let stream = w.stream(id);
    assert_eq!((stream.over, stream.earned), (true, None));
    assert!(!w.finish(id, 1));
}

#[test]
fn a_last_commit_that_cannot_be_read_ends_a_stream_with_what_was_earned_unknown() {
    let w = world();
    for bad in [&[7; 15][..], &[7; 17], &[7]] {
        let stream = w.roll_back(bad);
        assert_eq!((stream.over, stream.earned), (true, None));
    }
    // One that can be read still counts.
    let stream = w.roll_back(&420_i128.to_be_bytes());
    assert_eq!((stream.over, stream.earned), (true, Some(420)));
}

#[test]
fn a_release_that_cannot_be_read_is_refused() {
    let w = world();
    let id = w.open();
    let (app, key) = (&w.streams.address, &key(&w.chain, &w.payer, id));
    let session = w.stream(id).session;
    let bad = Bytes::from_array(&w.chain, &[7; 15]);
    assert!(!w.hub.commit(app, key, session, 1, &bad, true, None));
    assert!(!w.stream(id).over);
    assert!(w.finish(id, 420));
    assert_eq!(w.stream(id).earned, Some(420));
}

#[test]
fn terms_have_to_make_sense() {
    let w = world();
    let open = |per_second: i128, time: u64| {
        let opened = w
            .streams
            .try_open(&w.payer, &w.to, &per_second, &time, &w.from);
        opened.err().map(|e| e.unwrap())
    };
    assert_eq!(open(0, 60), Some(Error::BadRate));
    assert_eq!(open(MOST + 1, 60), Some(Error::BadRate));
    assert_eq!(open(1, 0), Some(Error::BadTime));
    assert_eq!(open(1, u64::MAX), Some(Error::BadTime));
    // Longer than three days could outlast the session, and ten minutes of those are for the first money.
    assert_eq!(open(1, 258_601), Some(Error::BadTime));
    assert_eq!(open(MOST, LONGEST), None);
}
