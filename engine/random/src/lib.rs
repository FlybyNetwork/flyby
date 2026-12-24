//! Random values that follow from the operator's key and the request alone, with a proof:
//! a verifiable random function in the manner of RFC 9381, on Ristretto255 with SHA-256.
#![cfg_attr(not(feature = "dev"), no_std)]

use flyby_engine::*;
use thruput_sdk::crypto::{ristretto255_msm, sha256};
use thruput_sdk::storage::{Map, Value};
use thruput_sdk::*;

thruput_sdk::declare_mock_contract!();

/// The generator of Ristretto255.
const BASE: [u8; 32] = [
    0xe2, 0xf2, 0xae, 0x0a, 0x6a, 0xbc, 0x4e, 0x71, 0xa8, 0x84, 0xa9, 0x61, 0xc5, 0x00, 0x51, 0x5f,
    0x58, 0xe3, 0x0b, 0x6a, 0xa5, 0x82, 0xdd, 0x8d, 0xb6, 0xa6, 0x59, 0x45, 0xe0, 0x8d, 0x2d, 0x76,
];

#[thruput_sdk::storage]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Random {
    key: Value<[u8; 32]>,
    requests: Map<(ContractAddress, u64), Value<Asked>>,
}

#[contract_type]
#[derive(Clone, Copy, Debug)]
pub struct Asked {
    /// Kept once answered, or a player could ask again with a seed that did well.
    pub count: u64,
    /// Until it is answered.
    pub seed: Option<[u8; 32]>,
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
        let mut point = hash(b"flyby_random/ask", [app.as_slice(), &tag, &count, seed, &[n]]);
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

#[contract]
impl FlybyRandom for Random {
    fn initialize(&mut self, key: [u8; 32]) {
        ensure(
            self.key.try_get().none_if_missing().is_none(),
            RandomError::AlreadyInitialized,
        );
        ensure(key != [0; 32], RandomError::WrongKey);
        self.key.set_exclusive(&key);
    }

    fn key(&self) -> [u8; 32] {
        self.key.get()
    }

    fn request(&mut self, tag: u64, seed: [u8; 32]) {
        let app = get_caller();
        let mut slot = self.requests.at_mut(&(app, tag));
        let last = slot.try_get().none_if_missing();
        ensure(
            last.is_none_or(|asked| asked.seed.is_none()),
            RandomError::AlreadyAsked,
        );
        let count = last.map_or(0, |asked| asked.count) + 1;
        slot.set_exclusive(&Asked {
            count,
            seed: Some(seed),
        });
        log_event(&RandomRequestEvent {
            app,
            tag,
            count,
            seed,
            key: self.key.get(),
        });
    }

    fn fulfil(&mut self, app: &ContractAddress, tag: u64, proof: &Proof) {
        let mut slot = self.requests.at_mut(&(*app, tag));
        let asked = slot.try_get().none_if_missing();
        let Some(Asked {
            count,
            seed: Some(seed),
        }) = asked
        else {
            throw(RandomError::NoRequest)
        };
        let point = point_of(app, tag, count, &seed).or_throw(RandomError::WrongProof);
        ensure(
            holds(&self.key.get(), &point, proof),
            RandomError::WrongProof,
        );
        let value = value_of(proof);
        slot.set_exclusive(&Asked { count, seed: None });
        log_event(&RandomEvent {
            app: *app,
            tag,
            count,
            proof: *proof,
            value,
        });
        FlybyRandomAppClient::new(app).flyby_random(tag, value);
    }
}

/// What the operator does, for tests. Call it inside a transaction.
#[cfg(feature = "dev")]
pub mod prover {
    use super::*;
    use curve25519_dalek::{constants::RISTRETTO_BASEPOINT_POINT as BASE, ristretto::*, scalar::*};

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
}
