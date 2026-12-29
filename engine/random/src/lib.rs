//! Random values that follow from the operator's key and the request alone, with a proof:
//! a verifiable random function in the manner of RFC 9381, on Ristretto255 with SHA-256.
//!
//! A sealed request has a second part, which the operator can't know when it answers: secrets of the users, of which it has
//! only the hashes, or a Stellar ledger that closes later.
#![cfg_attr(not(feature = "dev"), no_std)]

extern crate alloc;

use alloc::vec::Vec;
use flyby_engine::*;
use thruput_sdk::crypto::{ristretto255_msm, sha256, verify_signature_ed25519};
use thruput_sdk::storage::{Map, Value};
use thruput_sdk::*;

thruput_sdk::declare_mock_contract!();

/// The generator of Ristretto255.
const BASE: [u8; 32] = [
    0xe2, 0xf2, 0xae, 0x0a, 0x6a, 0xbc, 0x4e, 0x71, 0xa8, 0x84, 0xa9, 0x61, 0xc5, 0x00, 0x51, 0x5f,
    0x58, 0xe3, 0x0b, 0x6a, 0xa5, 0x82, 0xdd, 0x8d, 0xb6, 0xa6, 0x59, 0x45, 0xe0, 0x8d, 0x2d, 0x76,
];

/// A ledger has to close this long after the operator's part was out, as Stellar's clock may be a little ahead of ours.
pub const AFTER_MS: u64 = 1000;
/// And no later than this after that. Stellar's nodes time their ledgers five seconds apart or more, so only one fits in. That is how
/// they run and no rule: of two that come closer, both could count.
pub const WITHIN_MS: u64 = 5000;
/// `ENVELOPE_TYPE_SCPVALUE`, which Stellar's validators put before what they sign.
const SIGNED_AS: u32 = 4;

#[thruput_sdk::storage]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Random {
    key: Value<[u8; 32]>,
    stellar: Value<Validators>,
    requests: Map<(ContractAddress, u64), Value<Asked>>,
}

#[contract_type]
#[derive(Clone, Debug)]
pub struct Asked {
    /// Kept once answered, or a player could ask again with a seed that did well.
    pub count: u64,
    /// Until the app has its number, or gave it up.
    pub seed: Option<[u8; 32]>,
    pub sealed: Option<Sealed>,
}

/// The SHA-256 of a name for its use and of the parts.
fn hash<const N: usize>(name: &[u8; 16], parts: [&[u8]; N]) -> [u8; 32] {
    let mut bytes = [0; 176];
    bytes[..16].copy_from_slice(name);
    let mut end = 16;
    for part in parts {
        bytes[end..end + part.len()].copy_from_slice(part);
        end += part.len();
    }
    *sha256(&bytes[..end])
}

/// a A + b B, or nothing if one of them is not a scalar or not a point.
fn sum(a: &[u8; 32], point_a: &[u8; 32], b: &[u8; 32], point_b: &[u8; 32]) -> Option<[u8; 32]> {
    let mut terms = [0; 128];
    for (i, part) in [a, point_a, b, point_b].into_iter().enumerate() {
        terms[32 * i..32 * (i + 1)].copy_from_slice(part);
    }
    ristretto255_msm(&terms).ok().map(|point| *point)
}

/// The point of a request: the first of a row of hashes that is one, as about one in four is.
/// Nobody knows what multiple of the generator it is.
fn point_of(app: &ContractAddress, tag: u64, count: u64, seed: &[u8; 32]) -> Option<[u8; 32]> {
    (0..=u8::MAX).find_map(|n| {
        let (tag, count) = (tag.to_be_bytes(), count.to_be_bytes());
        let mut point = hash(
            b"flyby_random/ask",
            [app.as_slice(), &tag, &count, seed, &[n]],
        );
        point[0] &= 0xfe;
        point[31] &= 0x7f;
        let mut one = [0; 64];
        one[0] = 1;
        one[32..].copy_from_slice(&point);
        ristretto255_msm(&one).ok().map(|_| point)
    })
}

/// Whether the proof's point is `asked` times the same secret that `key` is a multiple by.
fn holds(key: &[u8; 32], asked: &[u8; 32], proof: &Proof) -> bool {
    let mut challenge = [0; 32];
    challenge[..16].copy_from_slice(&proof.challenge);
    let Some(u) = sum(&proof.response, &BASE, &challenge, key) else {
        return false;
    };
    let Some(v) = sum(&proof.response, asked, &challenge, &proof.point) else {
        return false;
    };
    let expected = hash(b"flyby_random/pro", [key, asked, &proof.point, &u, &v]);
    expected[..16] == proof.challenge
}

fn value_of(proof: &Proof) -> [u8; 32] {
    hash(b"flyby_random/val", [&proof.point])
}

/// The seed of a sealed request.
pub fn seal(terms: &[u8; 32], hashes: &[[u8; 32]]) -> [u8; 32] {
    let mut parts: [&[u8]; 1 + MOST_SECRETS] = [&[]; 1 + MOST_SECRETS];
    parts[0] = terms;
    for (part, hash) in parts[1..].iter_mut().zip(hashes) {
        *part = hash;
    }
    hash(b"flyby_random/sea", parts)
}

/// The number that the operator's part and a ledger give.
pub fn closed(value: &[u8; 32], ledger: &Ledger) -> [u8; 32] {
    let at = ledger.closed_ms.to_be_bytes();
    hash(b"flyby_random/led", [value, &ledger.transactions, &at])
}

/// What a validator signs of a ledger.
pub fn signed(network: &[u8; 32], ledger: &Ledger) -> [u8; 84] {
    let mut bytes = [0; 84];
    bytes[..32].copy_from_slice(network);
    bytes[32..36].copy_from_slice(&SIGNED_AS.to_be_bytes());
    bytes[36..68].copy_from_slice(&ledger.transactions);
    bytes[68..76].copy_from_slice(&ledger.closed.to_be_bytes());
    bytes[76..].copy_from_slice(&ledger.closed_ms.to_be_bytes());
    bytes
}

fn now_ms() -> u64 {
    *get_block_timepoint() / 1_000_000
}

impl Random {
    fn ask(&mut self, tag: u64, seed: [u8; 32], sealed: Option<Sealed>) {
        let app = get_caller();
        let mut slot = self.requests.at_mut(&(app, tag));
        let last = slot.try_get().none_if_missing();
        ensure(
            last.as_ref().is_none_or(|asked| asked.seed.is_none()),
            RandomError::AlreadyAsked,
        );
        let count = last.map_or(0, |asked| asked.count) + 1;
        slot.set_exclusive(&Asked {
            count,
            seed: Some(seed),
            sealed: sealed.clone(),
        });
        log_event(&RandomRequestEvent {
            app,
            tag,
            count,
            seed,
            key: self.key.get(),
        });
        if let Some(Sealed { terms, hashes, .. }) = sealed {
            log_event(&RandomSealEvent {
                app,
                tag,
                count,
                terms,
                hashes,
            });
        }
    }

    /// A sealed request that has no number yet, and its count.
    fn unopened(&self, app: &ContractAddress, tag: u64) -> (u64, Sealed) {
        let asked = self.requests.at(&(*app, tag)).try_get().none_if_missing();
        let asked = asked.or_throw(RandomError::NoRequest);
        (asked.count, asked.sealed.or_throw(RandomError::NoRequest))
    }

    /// The request with this secret in it.
    fn with(
        &mut self,
        app: &ContractAddress,
        tag: u64,
        place: u32,
        secret: [u8; 32],
    ) -> (u64, Sealed) {
        let (count, mut sealed) = self.unopened(app, tag);
        ensure(sealed.answer.is_some(), RandomError::NotAnswered);
        let at = place as usize;
        let known = sealed.secrets.get(at).copied().flatten();
        // Its app has not taken the number yet.
        if known == Some(secret) && sealed.number().is_some() {
            return (count, sealed);
        }
        ensure(
            known.is_none() && sealed.hashes.get(at) == Some(&*sha256(&secret)),
            RandomError::WrongSecret,
        );
        sealed.secrets[at] = Some(secret);
        log_event(&RandomOpenEvent {
            app: *app,
            tag,
            count,
            place,
            secret,
            value: sealed.number(),
        });
        let mut slot = self.requests.at_mut(&(*app, tag));
        let seed = slot.get().seed;
        slot.set_exclusive(&Asked {
            count,
            seed,
            sealed: Some(sealed.clone()),
        });
        (count, sealed)
    }

    /// Ends a request. Its count stays.
    fn close(&mut self, app: &ContractAddress, tag: u64, count: u64) {
        self.requests.at_mut(&(*app, tag)).set_exclusive(&Asked {
            count,
            seed: None,
            sealed: None,
        });
    }
}

#[contract]
impl FlybyRandom for Random {
    fn initialize(&mut self, key: [u8; 32], stellar: &Validators) {
        ensure(
            self.key.try_get().none_if_missing().is_none(),
            RandomError::AlreadyInitialized,
        );
        ensure(key != [0; 32], RandomError::WrongKey);
        self.key.set_exclusive(&key);
        self.stellar.set_exclusive(stellar);
    }

    fn validators(&self) -> Validators {
        self.stellar.get()
    }

    fn key(&self) -> [u8; 32] {
        self.key.get()
    }

    fn request(&mut self, tag: u64, seed: [u8; 32]) {
        self.ask(tag, seed, None);
    }

    fn request_sealed(&mut self, tag: u64, terms: [u8; 32], hashes: &Vec<[u8; 32]>) {
        let is_right = (1..=MOST_SECRETS).contains(&hashes.len());
        ensure(is_right, RandomError::BadSeal);
        let sealed = Sealed {
            terms,
            hashes: hashes.clone(),
            secrets: alloc::vec![None; hashes.len()],
            answer: None,
        };
        self.ask(tag, seal(&terms, hashes), Some(sealed));
    }

    fn request_ledger(&mut self, tag: u64, terms: [u8; 32]) {
        let sealed = Sealed {
            terms,
            hashes: Vec::new(),
            secrets: Vec::new(),
            answer: None,
        };
        self.ask(tag, seal(&terms, &[]), Some(sealed));
    }

    fn fulfil(&mut self, app: &ContractAddress, tag: u64, proof: &Proof) {
        let mut slot = self.requests.at_mut(&(*app, tag));
        let asked = slot.try_get().none_if_missing();
        let Some(Asked {
            count,
            seed: Some(seed),
            sealed,
        }) = asked
        else {
            throw(RandomError::NoRequest)
        };
        let is_open = sealed.as_ref().is_none_or(|sealed| sealed.answer.is_none());
        ensure(is_open, RandomError::NoRequest);
        let point = point_of(app, tag, count, &seed).or_throw(RandomError::WrongProof);
        ensure(
            holds(&self.key.get(), &point, proof),
            RandomError::WrongProof,
        );
        let value = value_of(proof);
        let is_sealed = sealed.is_some();
        slot.set_exclusive(&Asked {
            count,
            seed: is_sealed.then_some(seed),
            sealed: sealed.map(|sealed| Sealed {
                answer: Some(Answer {
                    value,
                    at: now_ms(),
                }),
                ..sealed
            }),
        });
        log_event(&RandomEvent {
            app: *app,
            tag,
            count,
            proof: *proof,
            value,
        });
        if !is_sealed {
            FlybyRandomAppClient::new(app).flyby_random(tag, value);
        }
    }

    fn open(&mut self, app: &ContractAddress, tag: u64, place: u32, secret: [u8; 32]) {
        let (count, sealed) = self.with(app, tag, place, secret);
        if let Some(value) = sealed.number() {
            self.close(app, tag, count);
            FlybyRandomAppClient::new(app).flyby_random(tag, value);
        }
    }

    fn put(&mut self, app: &ContractAddress, tag: u64, place: u32, secret: [u8; 32]) {
        self.with(app, tag, place, secret);
    }

    fn bring(&mut self, app: &ContractAddress, tag: u64, ledger: &Ledger) {
        let (count, sealed) = self.unopened(app, tag);
        ensure(sealed.hashes.is_empty(), RandomError::WrongSecret);
        let Answer { value, at } = sealed.answer.or_throw(RandomError::NotAnswered);
        let Validators { network, keys } = self.stellar.get();
        let from = at + AFTER_MS;
        let is_signed = ledger.closed_ms > from
            && ledger.closed_ms <= from + WITHIN_MS
            && keys.contains(&ledger.validator)
            && verify_signature_ed25519(
                &ledger.validator.into(),
                &ledger.signature.into(),
                &signed(&network, ledger),
            );
        ensure(is_signed, RandomError::WrongLedger);
        let value = closed(&value, ledger);
        self.close(app, tag, count);
        log_event(&RandomLedgerEvent {
            app: *app,
            tag,
            count,
            ledger: *ledger,
            value,
        });
        FlybyRandomAppClient::new(app).flyby_random(tag, value);
    }

    fn take_back(&mut self, tag: u64) -> Sealed {
        let app = get_caller();
        let (count, sealed) = self.unopened(&app, tag);
        self.close(&app, tag, count);
        log_event(&RandomTakenEvent {
            app,
            tag,
            count,
            sealed: sealed.clone(),
        });
        sealed
    }

    fn sealed(&self, app: &ContractAddress, tag: u64) -> Option<Sealed> {
        let asked = self.requests.at(&(*app, tag)).try_get().none_if_missing();
        asked?.sealed
    }
}

/// What the operator does, for tests. Call it inside a transaction.
#[cfg(feature = "dev")]
pub mod prover {
    use super::*;
    use curve25519_dalek::{constants::RISTRETTO_BASEPOINT_POINT as BASE, ristretto::*, scalar::*};
    use ed25519_dalek::{Signer, SigningKey};

    pub fn key(secret: u64) -> [u8; 32] {
        (BASE * Scalar::from(secret)).compress().to_bytes()
    }

    pub fn prove(
        secret: u64,
        app: &ContractAddress,
        tag: u64,
        count: u64,
        seed: &[u8; 32],
    ) -> Proof {
        let asked = point_of(app, tag, count, seed).unwrap();
        let on = CompressedRistretto(asked).decompress().unwrap();
        let (secret, once) = (Scalar::from(secret), Scalar::from(77u64));
        let point = (on * secret).compress().to_bytes();
        let [key, u, v] = [BASE * secret, BASE * once, on * once].map(|p| p.compress().to_bytes());
        let all = hash(b"flyby_random/pro", [&key, &asked, &point, &u, &v]);
        let challenge: [u8; 16] = all[..16].try_into().unwrap();
        let response = once - Scalar::from(u128::from_le_bytes(challenge)) * secret;
        Proof {
            point,
            challenge,
            response: response.to_bytes(),
        }
    }

    pub fn value(proof: &Proof) -> [u8; 32] {
        value_of(proof)
    }

    /// A network with this one validator.
    pub fn stellar(validator: u8) -> Validators {
        let key = SigningKey::from_bytes(&[validator; 32]);
        Validators {
            network: [1; 32],
            keys: alloc::vec![key.verifying_key().to_bytes()],
        }
    }

    pub fn ledger(validator: u8, transactions: [u8; 32], closed_ms: u64) -> Ledger {
        let key = SigningKey::from_bytes(&[validator; 32]);
        let mut ledger = Ledger {
            transactions,
            closed: closed_ms / 1000,
            closed_ms,
            validator: key.verifying_key().to_bytes(),
            signature: [0; 64],
        };
        ledger.signature = key.sign(&signed(&[1; 32], &ledger)).to_bytes();
        ledger
    }
}
