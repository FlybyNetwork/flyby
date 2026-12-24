use ed25519_dalek::{Signer, SigningKey};
use flyby_engine::*;
use flyby_keys::{FRESH, LONGEST, message};
use sha2::{Digest, Sha256};
use thruput_sdk::*;

const PLACE: &str = "operator 1 of CHUB";
/// 2099-12-24 09:05:00 UTC. The test chain starts at today's date and cannot go back.
const NOW: u64 = 4_101_786_300;
const DAY: u64 = 86_400;

fn who(name: &str) -> ContractAddress {
    ContractAddress::named(name)
}

fn keys() -> FlybyKeysClient {
    FlybyKeysClient::new(&who("keys"))
}

fn owner(n: u8) -> SigningKey {
    SigningKey::from_bytes(&[n; 32])
}

fn account(n: u8) -> StellarAddress {
    StellarAddress::Account(owner(n).verifying_key().to_bytes())
}

fn sign(n: u8, place: &str, app: &str, key: &str, issued: u64, ends: u64) -> (Pass, [u8; 64]) {
    let pass = Pass {
        account: owner(n).verifying_key().to_bytes(),
        issued,
        ends,
    };
    let text = message(place, &who(app), &who(key), &pass);
    let text = format!("Stellar Signed Message:\n{text}");
    let signature = owner(n).sign(&Sha256::digest(text));
    (pass, signature.to_bytes())
}

struct Chain(TestEnvironmentHandle);

impl Chain {
    fn new() -> Self {
        let env = TestEnvironment::no_cost();
        flyby_keys::register_mock_contract(&env).deploy_contract_to(&who("keys"));
        let c = Chain(env);
        c.run("operator", || {
            keys().initialize(PLACE.as_bytes().try_into().unwrap())
        })
        .assert_success();
        c.at(NOW);
        c
    }

    fn at(&self, second: u64) {
        self.0
            .advance_block_at(TimePoint::new(second * 1_000_000_000));
    }

    fn run<R: xdr::WriteXDR + 'static>(
        &self,
        caller: &str,
        f: impl FnOnce() -> R + std::panic::UnwindSafe + 'static,
    ) -> TransactResult {
        self.0.transact(|tx| tx.call(&who(caller)).run(f))
    }

    /// `key` brings what was signed for `app`.
    fn allow(&self, key: &str, app: &'static str, signed: (Pass, [u8; 64])) -> TransactResult {
        self.run(key, move || keys().allow(&who(app), &signed.0, signed.1))
    }

    fn account(&self, app: &'static str, key: &'static str) -> Option<StellarAddress> {
        self.run("anyone", move || keys().account(&who(app), &who(key)))
            .assert_return_as()
    }
}

fn fails(result: TransactResult, with: KeysError) {
    assert_eq!(result.assert_abort_as::<KeysError>(), with);
}

#[test]
fn people_can_read_what_they_sign() {
    let pass = Pass {
        account: [0; 32],
        issued: 1_798_103_100,
        ends: 1_835_395_199,
    };
    let text = message(PLACE, &[1; 32].into(), &[2; 32].into(), &pass);
    assert_eq!(
        text,
        "Let a key in this page act for me.\n\n\
         App: 4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi\n\
         Key: 8qbHbw2BbbTHBW1sbeqakYXVKRQM8Ne7pLK7m6CVfeR\n\
         Session: operator 1 of CHUB\n\
         Signed: 2026-12-24 09:05:00 UTC\n\
         Until: 2028-02-28 23:59:59 UTC"
    );
    for (unix, date) in [
        (0, "1970-01-01 00:00:00"),
        (951_782_400, "2000-02-29 00:00:00"),
        (1_835_395_200, "2028-02-29 00:00:00"),
        (1_830_297_599, "2027-12-31 23:59:59"),
        (4_107_542_400, "2100-03-01 00:00:00"),
    ] {
        let pass = Pass { ends: unix, ..pass };
        let text = message(PLACE, &[1; 32].into(), &[2; 32].into(), &pass);
        assert!(text.ends_with(&format!("Until: {date} UTC")), "{text}");
    }
}

#[test]
fn a_key_acts_for_an_account_in_one_app_until_its_time() {
    let c = Chain::new();
    c.allow("key", "game", sign(1, PLACE, "game", "key", NOW, NOW + DAY))
        .assert_success();
    c.at(NOW + 1);
    assert_eq!(c.account("game", "key"), Some(account(1)));
    assert_eq!(c.account("shop", "key"), None);
    assert_eq!(c.account("game", "other"), None);
    c.at(NOW + DAY - 1);
    assert_eq!(c.account("game", "key"), Some(account(1)));
    c.at(NOW + DAY);
    assert_eq!(c.account("game", "key"), None);
}

#[test]
fn a_signature_works_only_for_what_it_says() {
    let c = Chain::new();
    let good = || sign(1, PLACE, "game", "key", NOW, NOW + DAY);
    let bad = |key: &str, app, signed| fails(c.allow(key, app, signed), KeysError::BadSignature);
    // Another key cannot use it, nor the same key in another app.
    bad("thief", "game", good());
    bad("key", "shop", good());
    bad(
        "key",
        "game",
        sign(1, "operator 2 of CHUB", "game", "key", NOW, NOW + DAY),
    );
    let (mut pass, signature) = good();
    pass.ends += 1;
    bad("key", "game", (pass, signature));
    let (mut pass, signature) = good();
    pass.account = owner(2).verifying_key().to_bytes();
    bad("key", "game", (pass, signature));
    c.at(NOW + 1);
    assert_eq!(c.account("game", "key"), None);
}

#[test]
fn a_new_key_ends_the_last_and_nothing_old_comes_back() {
    let c = Chain::new();
    let first = sign(1, PLACE, "game", "phone", NOW, NOW + DAY);
    c.allow("phone", "game", first).assert_success();
    c.at(NOW + 5);
    c.allow(
        "laptop",
        "game",
        sign(1, PLACE, "game", "laptop", NOW + 5, NOW + DAY),
    )
    .assert_success();
    c.at(NOW + 6);
    assert_eq!(c.account("game", "phone"), None);
    assert_eq!(c.account("game", "laptop"), Some(account(1)));
    fails(c.allow("phone", "game", first), KeysError::Replaced);

    // Nor once the newer key has left.
    c.run("laptop", || keys().leave(&who("game")))
        .assert_success();
    c.at(NOW + 7);
    assert_eq!(c.account("game", "laptop"), None);
    fails(c.allow("phone", "game", first), KeysError::Replaced);
    let again = sign(1, PLACE, "game", "laptop", NOW + 5, NOW + DAY);
    fails(c.allow("laptop", "game", again), KeysError::Replaced);
    fails(
        c.run("laptop", || keys().leave(&who("game"))),
        KeysError::NoPass,
    );
}

#[test]
fn accounts_and_apps_do_not_get_in_each_others_way() {
    let c = Chain::new();
    c.allow("key", "game", sign(1, PLACE, "game", "key", NOW, NOW + DAY))
        .assert_success();
    c.allow("key", "shop", sign(1, PLACE, "shop", "key", NOW, NOW + DAY))
        .assert_success();
    c.allow(
        "friend",
        "game",
        sign(2, PLACE, "game", "friend", NOW, NOW + DAY),
    )
    .assert_success();
    c.at(NOW + 1);
    assert_eq!(c.account("game", "key"), Some(account(1)));
    assert_eq!(c.account("shop", "key"), Some(account(1)));
    assert_eq!(c.account("game", "friend"), Some(account(2)));
    // The key moves to another account, and stops acting for the first.
    c.allow(
        "key",
        "game",
        sign(3, PLACE, "game", "key", NOW + 1, NOW + DAY),
    )
    .assert_success();
    c.at(NOW + 2);
    assert_eq!(c.account("game", "key"), Some(account(3)));
    assert_eq!(c.account("game", "friend"), Some(account(2)));
}

#[test]
fn signatures_are_fresh_and_do_not_last_for_ever() {
    let c = Chain::new();
    let at = |issued, ends| c.allow("key", "game", sign(1, PLACE, "game", "key", issued, ends));
    fails(at(NOW - FRESH - 1, NOW + DAY), KeysError::BadTime);
    fails(at(NOW + FRESH + 1, NOW + DAY), KeysError::BadTime);
    fails(at(u64::MAX, u64::MAX), KeysError::BadTime);
    fails(at(NOW, NOW), KeysError::BadTime);
    fails(at(NOW, NOW + LONGEST + 1), KeysError::BadTime);
    at(NOW - FRESH, NOW - FRESH + LONGEST).assert_success();
}

#[test]
fn a_session_is_named_once() {
    let c = Chain::new();
    let again = c.run("anyone", || keys().initialize(b"x"[..].try_into().unwrap()));
    fails(again, KeysError::AlreadyInitialized);
}
