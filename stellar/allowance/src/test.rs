use super::*;
use ed25519_dalek::{Signer, SigningKey};
use soroban_sdk::{
    auth::ContractContext,
    testutils::{storage::Instance as _, Address as _, Ledger as _},
    token::{StellarAssetClient, TokenClient},
    vec, xdr, Bytes, IntoVal, InvokeError, Symbol, Val,
};

/// The key made from 32 bytes of 1, and its signature of 32 bytes of 7.
const AGENT: &str = "8a88e3dd7409f195fd52db2d3cba5d72ca6709bf1d94121bf3748801b40f6f5c";
const SIGNATURE: &str = "0e1bd06c6ab98ef354701a00c55715d1b65a915d898b9f68e8e48b037c345c5675a243feeae3e7c4deca2da6d340854edc5b86655461e74d9d65e02333521f0e";
const START: u64 = 1_800_000_000;

fn bytes<const N: usize>(env: &Env, hex: &str) -> BytesN<N> {
    let mut raw = [0; N];
    for (at, byte) in raw.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&hex[2 * at..2 * at + 2], 16).unwrap();
    }
    BytesN::from_array(env, &raw)
}

struct World {
    chain: Env,
    token: TokenClient<'static>,
    owner: Address,
    shop: Address,
}

fn world() -> World {
    let chain = Env::default();
    chain.mock_all_auths();
    chain.ledger().set_timestamp(START);
    let admin = Address::generate(&chain);
    let token = chain.register_stellar_asset_contract_v2(admin).address();
    let owner = Address::generate(&chain);
    StellarAssetClient::new(&chain, &token).mint(&owner, &10_000);
    World {
        token: TokenClient::new(&chain, &token),
        shop: Address::generate(&chain),
        owner,
        chain,
    }
}

impl World {
    /// 1000 in all, 100 at once, for 600 seconds.
    fn open(&self) -> AccountClient<'static> {
        self.open_as(vec![&self.chain, self.shop.clone()], 100, 600, 1000)
    }

    fn open_as(
        &self,
        to: Vec<Address>,
        per_minute: i128,
        time: u64,
        total: i128,
    ) -> AccountClient<'static> {
        let agent: BytesN<32> = bytes(&self.chain, AGENT);
        let token = self.token.address.clone();
        let terms = (
            self.owner.clone(),
            agent,
            token,
            to,
            per_minute,
            time,
            total,
        );
        let at = self.chain.register(Account, terms);
        AccountClient::new(&self.chain, &at)
    }

    fn call(&self, contract: &Address, name: &str, args: Vec<Val>) -> Context {
        Context::Contract(ContractContext {
            contract: contract.clone(),
            fn_name: Symbol::new(&self.chain, name),
            args,
        })
    }

    fn transfer(&self, from: &AccountClient, to: &Address, amount: i128) -> Context {
        let args = (from.address.clone(), to.clone(), amount).into_val(&self.chain);
        self.call(&self.token.address, "transfer", args)
    }

    fn ask(
        &self,
        account: &AccountClient,
        calls: Vec<Context>,
    ) -> Result<(), Result<Error, InvokeError>> {
        let signature: BytesN<64> = bytes(&self.chain, SIGNATURE);
        self.ask_signed(account, calls, signature)
    }

    fn ask_signed(
        &self,
        account: &AccountClient,
        calls: Vec<Context>,
        signature: BytesN<64>,
    ) -> Result<(), Result<Error, InvokeError>> {
        self.chain.try_invoke_contract_check_auth::<Error>(
            &account.address,
            &BytesN::from_array(&self.chain, &[7; 32]),
            signature.into_val(&self.chain),
            &calls,
        )
    }

    fn pay(&self, account: &AccountClient, amount: i128) -> Result<(), Result<Error, InvokeError>> {
        self.ask(
            account,
            vec![&self.chain, self.transfer(account, &self.shop, amount)],
        )
    }

    fn after(&self, seconds: u64) {
        self.chain.ledger().set_timestamp(START + seconds);
    }
}

#[test]
fn holds_what_its_owner_put_in() {
    let world = world();
    let account = world.open();
    assert_eq!(world.token.balance(&account.address), 1000);
    assert_eq!(world.token.balance(&world.owner), 9000);
    let allowance = account.allowance();
    assert_eq!((allowance.total, allowance.spent), (1000, 0));
    assert_eq!(allowance.ends, START + 600);
}

fn lives_for(world: &World, account: &AccountClient) -> u32 {
    world.chain.as_contract(&account.address, || {
        world.chain.storage().instance().get_ttl()
    })
}

#[test]
fn outlasts_its_time_on_stellar() {
    let world = world();
    // As on Stellar: seven days, for what nobody renews.
    world
        .chain
        .ledger()
        .set_min_persistent_entry_ttl(7 * 17_280);
    let to = vec![&world.chain, world.shop.clone()];
    for time in [30, 600, LONGEST] {
        let account = world.open_as(to.clone(), 100, time, 1000);
        assert!(u64::from(lives_for(&world, &account)) * 4 > time);
    }
    let account = world.open_as(to.clone(), 100, LONGEST, 1000);
    // After 20 days with a ledger every 5 seconds, and after 20 with one every 3.
    let days = 20 * 86_400;
    for (seconds, ledgers) in [(days, days / 5), (days + 60, days / 3)] {
        world.after(seconds);
        world.chain.ledger().set_sequence_number(ledgers as u32);
        assert_eq!(world.pay(&account, 60), Ok(()));
        assert!(u64::from(lives_for(&world, &account)) * 4 >= LONGEST - seconds);
    }
}

/// A signature can be put in another form by whoever sends it. It's still the one payment.
#[test]
fn knows_a_payment_in_any_form() {
    use xdr::{
        HashIdPreimage, HashIdPreimageSorobanAuthorizationWithAddress, Int128Parts,
        InvokeContractArgs, Limits, ScVal, SorobanAddressCredentials,
        SorobanAddressCredentialsWithDelegates, SorobanAuthorizationEntry,
        SorobanAuthorizedFunction, SorobanAuthorizedInvocation, SorobanCredentials, VecM, WriteXdr,
    };
    let world = world();
    let account = world.open();
    let args = InvokeContractArgs {
        contract_address: (&world.token.address).into(),
        function_name: "transfer".try_into().unwrap(),
        args: [
            ScVal::Address((&account.address).into()),
            ScVal::Address((&world.shop).into()),
            ScVal::I128(Int128Parts { hi: 0, lo: 60 }),
        ]
        .try_into()
        .unwrap(),
    };
    let root_invocation = SorobanAuthorizedInvocation {
        function: SorobanAuthorizedFunction::ContractFn(args),
        sub_invocations: VecM::default(),
    };
    let (nonce, until) = (5, world.chain.ledger().sequence() + 10);
    let signed = HashIdPreimage::SorobanAuthorizationWithAddress(
        HashIdPreimageSorobanAuthorizationWithAddress {
            network_id: xdr::Hash(world.chain.ledger().network_id().to_array()),
            nonce,
            signature_expiration_ledger: until,
            address: (&account.address).into(),
            invocation: root_invocation.clone(),
        },
    )
    .to_xdr(Limits::none())
    .unwrap();
    let payload: BytesN<32> = world
        .chain
        .crypto()
        .sha256(&Bytes::from_slice(&world.chain, &signed))
        .into();
    let signature = SigningKey::from_bytes(&[1; 32]).sign(&payload.to_array());
    let credentials = SorobanAddressCredentials {
        address: (&account.address).into(),
        nonce,
        signature_expiration_ledger: until,
        signature: ScVal::Bytes(signature.to_bytes().to_vec().try_into().unwrap()),
    };
    let wrapped = SorobanAddressCredentialsWithDelegates {
        address_credentials: credentials.clone(),
        delegates: VecM::default(),
    };
    let send = |credentials| {
        world.chain.set_auths(&[SorobanAuthorizationEntry {
            credentials,
            root_invocation: root_invocation.clone(),
        }]);
        world
            .token
            .try_transfer(&account.address, &world.shop, &60)
            .is_ok()
    };
    assert_eq!(account.paid(&payload), None);
    assert!(send(SorobanCredentials::AddressWithDelegates(wrapped)));
    assert!(account.paid(&payload).is_some());
    assert!(!send(SorobanCredentials::AddressV2(credentials)));
    assert_eq!(world.token.balance(&world.shop), 60);
}

#[test]
fn remembers_each_payment_for_good() {
    let world = world();
    let account = world.open();
    let payload = BytesN::from_array(&world.chain, &[7; 32]);
    assert_eq!(world.pay(&account, 101), Err(Ok(Error::TooFast)));
    assert_eq!(account.paid(&payload), None);
    world.chain.ledger().set_sequence_number(50);
    assert_eq!(world.pay(&account, 10), Ok(()));
    assert_eq!(account.paid(&payload), Some(50));
    assert_eq!(
        account.paid(&BytesN::from_array(&world.chain, &[8; 32])),
        None
    );
    // Long after Stellar has archived it.
    world.chain.ledger().set_sequence_number(5_000_000);
    assert_eq!(account.paid(&payload), Some(50));
}

#[test]
fn pays_within_its_limits() {
    let world = world();
    let account = world.open();
    assert_eq!(world.pay(&account, 60), Ok(()));
    assert_eq!(world.pay(&account, 40), Ok(()));
    assert_eq!(account.allowance().spent, 100);
    assert_eq!(world.pay(&account, 1), Err(Ok(Error::TooFast)));
    // Half a minute brings half of it back.
    world.after(30);
    assert_eq!(world.pay(&account, 51), Err(Ok(Error::TooFast)));
    assert_eq!(world.pay(&account, 50), Ok(()));
    assert_eq!(world.pay(&account, 1), Err(Ok(Error::TooFast)));
    assert_eq!(account.allowance().spent, 150);
}

#[test]
fn never_pays_more_than_its_total() {
    let world = world();
    let account = world.open_as(vec![&world.chain, world.shop.clone()], 100, 6000, 250);
    // More money in it than its owner signed for changes nothing.
    world.token.transfer(&world.owner, &account.address, &5000);
    assert_eq!(world.pay(&account, 100), Ok(()));
    world.after(60);
    assert_eq!(world.pay(&account, 100), Ok(()));
    world.after(120);
    assert_eq!(world.pay(&account, 51), Err(Ok(Error::NotEnough)));
    assert_eq!(world.pay(&account, 50), Ok(()));
    world.after(600);
    assert_eq!(world.pay(&account, 1), Err(Ok(Error::NotEnough)));
}

#[test]
fn counts_every_transfer_of_one_signature() {
    let world = world();
    let account = world.open();
    let one = world.transfer(&account, &world.shop, 60);
    let both = vec![&world.chain, one.clone(), one];
    assert_eq!(world.ask(&account, both), Err(Ok(Error::TooFast)));
    assert_eq!(account.allowance().spent, 0);
}

#[test]
fn pays_only_whom_its_owner_named() {
    let world = world();
    let other = Address::generate(&world.chain);
    let both = vec![&world.chain, world.shop.clone(), other.clone()];
    let account = world.open_as(both, 100, 600, 1000);
    for to in [&world.shop, &other] {
        let call = world.transfer(&account, to, 10);
        assert_eq!(world.ask(&account, vec![&world.chain, call]), Ok(()));
    }
    let call = world.transfer(&account, &Address::generate(&world.chain), 10);
    assert_eq!(
        world.ask(&account, vec![&world.chain, call]),
        Err(Ok(Error::NotPayee))
    );
}

#[test]
fn signs_nothing_but_transfers_of_its_token() {
    let world = world();
    let account = world.open();
    let args: Vec<Val> =
        (account.address.clone(), world.shop.clone(), 10_i128).into_val(&world.chain);
    let short: Vec<Val> = (account.address.clone(), world.shop.clone()).into_val(&world.chain);
    let token = &world.token.address;
    let other = Address::generate(&world.chain);
    for call in [
        world.call(token, "approve", args.clone()),
        world.call(token, "burn", args.clone()),
        world.call(&other, "transfer", args.clone()),
        world.call(&account.address, "transfer", args),
        world.call(token, "transfer", short),
    ] {
        assert_eq!(
            world.ask(&account, vec![&world.chain, call]),
            Err(Ok(Error::NotTransfer))
        );
    }
    for amount in [0, -10] {
        assert_eq!(world.pay(&account, amount), Err(Ok(Error::BadAmount)));
    }
}

#[test]
fn counts_no_transfer_of_somebody_else() {
    let world = world();
    let (account, other) = (world.open(), world.open());
    let calls = vec![&world.chain, world.transfer(&other, &world.shop, 60)];
    assert_eq!(world.ask(&account, calls), Err(Ok(Error::NotTransfer)));
    assert_eq!(account.allowance().spent, 0);
}

#[test]
fn pays_nothing_with_another_key() {
    let world = world();
    let account = world.open();
    let calls = vec![&world.chain, world.transfer(&account, &world.shop, 10)];
    let mut signature: BytesN<64> = bytes(&world.chain, SIGNATURE);
    signature.set(0, 1);
    assert!(world.ask_signed(&account, calls, signature).is_err());
    assert_eq!(account.allowance().spent, 0);
}

#[test]
fn ends_on_time_and_sends_the_rest_home() {
    let world = world();
    let account = world.open();
    world.after(599);
    assert_eq!(world.pay(&account, 10), Ok(()));
    // Before its time is up only the owner can end it.
    world.chain.set_auths(&[]);
    assert!(account.try_close().is_err());
    world.after(600);
    assert_eq!(world.pay(&account, 10), Err(Ok(Error::TooLate)));
    assert_eq!(account.close(), 1000);
    assert_eq!(world.token.balance(&world.owner), 10_000);
    assert_eq!(account.close(), 0);
}

#[test]
fn its_owner_ends_it_early() {
    let world = world();
    let account = world.open();
    world.after(10);
    assert_eq!(account.close(), 1000);
    assert_eq!(world.token.balance(&world.owner), 10_000);
    assert_eq!(world.pay(&account, 10), Err(Ok(Error::TooLate)));
}

#[test]
#[should_panic(expected = "Error(Contract, #1)")]
fn needs_a_limit() {
    let world = world();
    world.open_as(vec![&world.chain, world.shop.clone()], 0, 600, 1000);
}

#[test]
#[should_panic(expected = "Error(Contract, #2)")]
fn runs_no_longer_than_a_month() {
    let world = world();
    let to = vec![&world.chain, world.shop.clone()];
    world.open_as(to, 100, LONGEST + 1, 1000);
}

#[test]
#[should_panic(expected = "Error(Contract, #3)")]
fn needs_money() {
    let world = world();
    world.open_as(vec![&world.chain, world.shop.clone()], 100, 600, 0);
}

#[test]
#[should_panic(expected = "Error(Contract, #4)")]
fn needs_someone_to_pay() {
    let world = world();
    world.open_as(vec![&world.chain], 100, 600, 1000);
}

fn shops(world: &World, count: u32) -> Vec<Address> {
    Vec::from_iter(
        &world.chain,
        (0..count).map(|_| Address::generate(&world.chain)),
    )
}

#[test]
fn pays_twenty_shops_at_most_and_each_of_them() {
    let world = world();
    let to = shops(&world, MOST_PAYEES);
    let account = world.open_as(to.clone(), 100, 600, 1000);
    for shop in [to.first_unchecked(), to.last_unchecked()] {
        let transfer = world.transfer(&account, &shop, 10);
        assert_eq!(world.ask(&account, vec![&world.chain, transfer]), Ok(()));
    }
    assert_eq!(MOST_PAYEES, 20);
}

#[test]
#[should_panic(expected = "Error(Contract, #4)")]
fn does_not_pay_twenty_one_shops() {
    let world = world();
    world.open_as(shops(&world, MOST_PAYEES + 1), 100, 600, 1000);
}
