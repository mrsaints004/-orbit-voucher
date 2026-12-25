#![cfg(test)]

use super::*;
use ed25519_dalek::{Signer, SigningKey};
use soroban_sdk::{
    testutils::{Address as _, Events as _, Ledger as _},
    vec, BytesN, Env, Event as _, Vec,
};

fn setup() -> (Env, Address, Address, Address, SigningKey) {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(VoucherContract, ());
    let admin = Address::generate(&env);
    let asset = env.register_stellar_asset_contract_v2(admin.clone());
    let token_address = asset.address();
    let token = soroban_sdk::token::StellarAssetClient::new(&env, &token_address);
    let sponsor = Address::generate(&env);
    token.mint(&sponsor, &10_000);
    let signing_key = SigningKey::from_bytes(&[7; 32]);
    (env, contract_id, token_address, sponsor, signing_key)
}

fn claim_key(env: &Env, signing_key: &SigningKey) -> BytesN<32> {
    BytesN::from_array(env, &signing_key.verifying_key().to_bytes())
}

fn signed_claim(
    env: &Env,
    client: &VoucherContractClient,
    signing_key: &SigningKey,
    id: u64,
    recipient: &Address,
) -> BytesN<64> {
    let message = client.claim_message(&id, recipient);
    let message: std::vec::Vec<u8> = message.iter().collect();
    BytesN::from_array(env, &signing_key.sign(&message).to_bytes())
}

#[test]
fn claim_pays_only_the_signed_recipient_once() {
    let (env, contract_id, token_address, sponsor, signing_key) = setup();
    let client = VoucherContractClient::new(&env, &contract_id);
    let token = soroban_sdk::token::StellarAssetClient::new(&env, &token_address);
    let id = client.create(
        &42,
        &sponsor,
        &token_address,
        &2_500,
        &10_000,
        &claim_key(&env, &signing_key),
    );
    let recipient = Address::generate(&env);
    let signature = signed_claim(&env, &client, &signing_key, id, &recipient);

    client.claim(&id, &recipient, &signature);

    assert_eq!(token.balance(&recipient), 2_500);
    assert_eq!(token.balance(&sponsor), 7_500);
    assert_eq!(client.get_voucher(&id).status, VoucherStatus::Claimed);
    assert!(client.try_claim(&id, &recipient, &signature).is_err());
}

#[test]
fn claim_signature_cannot_be_replayed_to_a_different_recipient() {
    let (env, contract_id, token_address, sponsor, signing_key) = setup();
    let client = VoucherContractClient::new(&env, &contract_id);
    let id = client.create(
        &43,
        &sponsor,
        &token_address,
        &1_000,
        &10_000,
        &claim_key(&env, &signing_key),
    );
    let intended = Address::generate(&env);
    let attacker = Address::generate(&env);
    let signature = signed_claim(&env, &client, &signing_key, id, &intended);
    assert!(client.try_claim(&id, &attacker, &signature).is_err());
}

#[test]
fn expired_voucher_refunds_sponsor() {
    let (env, contract_id, token_address, sponsor, signing_key) = setup();
    let client = VoucherContractClient::new(&env, &contract_id);
    let token = soroban_sdk::token::StellarAssetClient::new(&env, &token_address);
    let id = client.create(
        &44,
        &sponsor,
        &token_address,
        &3_000,
        &100,
        &claim_key(&env, &signing_key),
    );
    env.ledger().set_timestamp(100);

    client.refund(&id);

    assert_eq!(token.balance(&sponsor), 10_000);
    assert_eq!(client.get_voucher(&id).status, VoucherStatus::Refunded);
    assert_eq!(client.try_refund(&id), Err(Ok(Error::AlreadyRefunded)));
    let signature = signed_claim(&env, &client, &signing_key, id, &sponsor);
    assert_eq!(
        client.try_claim(&id, &sponsor, &signature),
        Err(Ok(Error::AlreadyRefunded))
    );
}

#[test]
fn voucher_cannot_be_refunded_before_expiry() {
    let (env, contract_id, token_address, sponsor, signing_key) = setup();
    let client = VoucherContractClient::new(&env, &contract_id);
    let id = client.create(
        &45,
        &sponsor,
        &token_address,
        &3_000,
        &100,
        &claim_key(&env, &signing_key),
    );
    assert!(client.try_refund(&id).is_err());
}

#[test]
fn rejects_non_positive_amount() {
    let (env, contract_id, token_address, sponsor, signing_key) = setup();
    let client = VoucherContractClient::new(&env, &contract_id);

    assert_eq!(
        client.try_create(
            &46,
            &sponsor,
            &token_address,
            &0,
            &10_000,
            &claim_key(&env, &signing_key),
        ),
        Err(Ok(Error::InvalidAmount))
    );
}

#[test]
fn rejects_expiry_at_or_before_current_ledger_time() {
    let (env, contract_id, token_address, sponsor, signing_key) = setup();
    let client = VoucherContractClient::new(&env, &contract_id);
    env.ledger().set_timestamp(500);

    assert_eq!(
        client.try_create(
            &47,
            &sponsor,
            &token_address,
            &1_000,
            &500,
            &claim_key(&env, &signing_key),
        ),
        Err(Ok(Error::InvalidExpiry))
    );
}

#[test]
fn expired_voucher_cannot_be_claimed() {
    let (env, contract_id, token_address, sponsor, signing_key) = setup();
    let client = VoucherContractClient::new(&env, &contract_id);
    let id = client.create(
        &48,
        &sponsor,
        &token_address,
        &1_000,
        &100,
        &claim_key(&env, &signing_key),
    );
    env.ledger().set_timestamp(100);
    let recipient = Address::generate(&env);
    let signature = signed_claim(&env, &client, &signing_key, id, &recipient);

    assert_eq!(
        client.try_claim(&id, &recipient, &signature),
        Err(Ok(Error::Expired))
    );
}

#[test]
fn duplicate_voucher_id_does_not_lock_more_funds() {
    let (env, contract_id, token_address, sponsor, signing_key) = setup();
    let client = VoucherContractClient::new(&env, &contract_id);
    let token = soroban_sdk::token::StellarAssetClient::new(&env, &token_address);
    let key = claim_key(&env, &signing_key);
    client.create(&49, &sponsor, &token_address, &1_000, &10_000, &key);

    assert_eq!(
        client.try_create(&49, &sponsor, &token_address, &1_000, &10_000, &key),
        Err(Ok(Error::VoucherExists))
    );
    assert_eq!(token.balance(&sponsor), 9_000);
}

fn entry(env: &Env, id: u64, amount: i128, seed: u8) -> (BatchEntry, SigningKey) {
    let key = SigningKey::from_bytes(&[seed; 32]);
    (
        BatchEntry {
            id,
            amount,
            claim_key: claim_key(env, &key),
        },
        key,
    )
}

#[test]
fn batch_locks_total_once_and_each_voucher_claims_independently() {
    let (env, contract_id, token_address, sponsor, _) = setup();
    let client = VoucherContractClient::new(&env, &contract_id);
    let token = soroban_sdk::token::StellarAssetClient::new(&env, &token_address);
    let (a, key_a) = entry(&env, 100, 1_000, 1);
    let (b, _) = entry(&env, 101, 2_000, 2);
    let (c, key_c) = entry(&env, 102, 500, 3);

    let total = client.create_batch(&sponsor, &token_address, &1_000, &vec![&env, a, b, c]);

    assert_eq!(total, 3_500);
    assert_eq!(token.balance(&sponsor), 6_500);
    assert_eq!(token.balance(&contract_id), 3_500);

    let alice = Address::generate(&env);
    let carol = Address::generate(&env);
    let sig_a = signed_claim(&env, &client, &key_a, 100, &alice);
    let sig_c = signed_claim(&env, &client, &key_c, 102, &carol);
    client.claim(&100, &alice, &sig_a);
    client.claim(&102, &carol, &sig_c);
    assert_eq!(token.balance(&alice), 1_000);
    assert_eq!(token.balance(&carol), 500);

    // A key from one voucher cannot claim another voucher in the batch.
    let wrong = signed_claim(&env, &client, &key_a, 101, &alice);
    assert!(client.try_claim(&101, &alice, &wrong).is_err());
}

#[test]
fn batch_is_all_or_nothing() {
    let (env, contract_id, token_address, sponsor, _) = setup();
    let client = VoucherContractClient::new(&env, &contract_id);
    let token = soroban_sdk::token::StellarAssetClient::new(&env, &token_address);
    let (a, _) = entry(&env, 200, 1_000, 1);
    let (bad, _) = entry(&env, 201, 0, 2);

    assert_eq!(
        client.try_create_batch(&sponsor, &token_address, &1_000, &vec![&env, a, bad]),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(token.balance(&sponsor), 10_000);
    assert_eq!(client.try_get_voucher(&200), Err(Ok(Error::MissingVoucher)));
}

#[test]
fn batch_rejects_duplicate_ids_within_the_batch() {
    let (env, contract_id, token_address, sponsor, _) = setup();
    let client = VoucherContractClient::new(&env, &contract_id);
    let (a, _) = entry(&env, 300, 1_000, 1);
    let (b, _) = entry(&env, 300, 1_000, 2);

    assert_eq!(
        client.try_create_batch(&sponsor, &token_address, &1_000, &vec![&env, a, b]),
        Err(Ok(Error::VoucherExists))
    );
}

#[test]
fn batch_rejects_empty_and_oversized_batches() {
    let (env, contract_id, token_address, sponsor, _) = setup();
    let client = VoucherContractClient::new(&env, &contract_id);
    let empty: Vec<BatchEntry> = Vec::new(&env);
    assert_eq!(
        client.try_create_batch(&sponsor, &token_address, &1_000, &empty),
        Err(Ok(Error::EmptyBatch))
    );

    let mut big = Vec::new(&env);
    for i in 0..(MAX_BATCH as u64 + 1) {
        big.push_back(entry(&env, 400 + i, 1, 1).0);
    }
    assert_eq!(
        client.try_create_batch(&sponsor, &token_address, &1_000, &big),
        Err(Ok(Error::BatchTooLarge))
    );
}

#[test]
fn refund_batch_sweeps_only_open_expired_vouchers() {
    let (env, contract_id, token_address, sponsor, _) = setup();
    let client = VoucherContractClient::new(&env, &contract_id);
    let token = soroban_sdk::token::StellarAssetClient::new(&env, &token_address);
    let (a, key_a) = entry(&env, 500, 1_000, 1);
    let (b, _) = entry(&env, 501, 2_000, 2);
    let (c, _) = entry(&env, 502, 3_000, 3);
    client.create_batch(&sponsor, &token_address, &100, &vec![&env, a, b, c]);

    let alice = Address::generate(&env);
    let sig_a = signed_claim(&env, &client, &key_a, 500, &alice);
    client.claim(&500, &alice, &sig_a);

    // Before expiry nothing is refundable.
    assert_eq!(client.refund_batch(&vec![&env, 500, 501, 502]), 0);

    env.ledger().set_timestamp(100);
    // 500 is claimed and 999 does not exist: both are skipped.
    assert_eq!(client.refund_batch(&vec![&env, 500, 501, 502, 999]), 2);
    assert_eq!(token.balance(&sponsor), 9_000);
    assert_eq!(token.balance(&alice), 1_000);
    assert_eq!(client.get_voucher(&501).status, VoucherStatus::Refunded);

    // Sweeping again refunds nothing more.
    assert_eq!(client.refund_batch(&vec![&env, 501, 502]), 0);
    assert_eq!(token.balance(&sponsor), 9_000);
}

#[test]
fn get_vouchers_reads_many_and_marks_missing_ids() {
    let (env, contract_id, token_address, sponsor, _) = setup();
    let client = VoucherContractClient::new(&env, &contract_id);
    let (a, _) = entry(&env, 600, 1_000, 1);
    client.create_batch(&sponsor, &token_address, &1_000, &vec![&env, a]);

    let result = client.get_vouchers(&vec![&env, 600, 601]);
    assert_eq!(result.len(), 2);
    assert_eq!(result.get(0).unwrap().unwrap().amount, 1_000);
    assert_eq!(result.get(1).unwrap(), None);
}

#[test]
fn claim_publishes_an_event() {
    let (env, contract_id, token_address, sponsor, signing_key) = setup();
    let client = VoucherContractClient::new(&env, &contract_id);
    client.create(
        &700,
        &sponsor,
        &token_address,
        &1_000,
        &10_000,
        &claim_key(&env, &signing_key),
    );
    let recipient = Address::generate(&env);
    let signature = signed_claim(&env, &client, &signing_key, 700, &recipient);
    client.claim(&700, &recipient, &signature);

    let expected = VoucherClaimed {
        id: 700,
        recipient: recipient.clone(),
        token: token_address.clone(),
        amount: 1_000,
    };
    let events = env.events().all().filter_by_contract(&contract_id);
    assert_eq!(events, std::vec![expected.to_xdr(&env, &contract_id)]);
}

/// Fixed vectors shared with tests/claim.test.mjs: the browser and the
/// contract must build identical claim messages for G and C recipients.
#[test]
fn claim_message_matches_the_javascript_client() {
    let env = Env::default();
    let contract_id = env.register(VoucherContract, ());
    let client = VoucherContractClient::new(&env, &contract_id);
    let cases = [
        (
            "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7",
            "4f524249545f564f55434845525f434c41494d5f5631000000000000002a000000120000000000000000019472628ee78eb92714d22d0390963c24d927ea009999486e891fac2daa9c21",
        ),
        (
            "CBL4ZOQ2KNU4BSSAG7CMBNLYELXRSSJAJBGGRBBZYV2JO4LARGBZOSCO",
            "4f524249545f564f55434845525f434c41494d5f5631000000000000002a000000120000000157ccba1a5369c0ca4037c4c0b57822ef194920484c688439c574977160898397",
        ),
    ];
    for (strkey, hex) in cases {
        let recipient = Address::from_str(&env, strkey);
        let message: std::vec::Vec<u8> = client.claim_message(&42, &recipient).iter().collect();
        let encoded: std::string::String = message.iter().map(|b| std::format!("{b:02x}")).collect();
        assert_eq!(encoded, hex, "claim message for {strkey}");
    }
}

#[test]
fn sponsor_can_cancel_an_open_voucher_before_expiry() {
    let (env, contract_id, token_address, sponsor, signing_key) = setup();
    let client = VoucherContractClient::new(&env, &contract_id);
    let token = soroban_sdk::token::StellarAssetClient::new(&env, &token_address);
    client.create(&800, &sponsor, &token_address, &4_000, &10_000, &claim_key(&env, &signing_key));
    assert_eq!(token.balance(&sponsor), 6_000);

    client.cancel(&800);

    // Only the sponsor's signature was required.
    assert_eq!(env.auths().len(), 1);
    assert_eq!(env.auths()[0].0, sponsor);
    assert_eq!(token.balance(&sponsor), 10_000);
    assert_eq!(client.get_voucher(&800).status, VoucherStatus::Cancelled);

    // A leaked link is now worthless, and the voucher cannot be closed twice.
    let thief = Address::generate(&env);
    let signature = signed_claim(&env, &client, &signing_key, 800, &thief);
    assert_eq!(client.try_claim(&800, &thief, &signature), Err(Ok(Error::Cancelled)));
    assert_eq!(client.try_cancel(&800), Err(Ok(Error::Cancelled)));
    env.ledger().set_timestamp(10_000);
    assert_eq!(client.try_refund(&800), Err(Ok(Error::Cancelled)));
}

#[test]
fn cancel_requires_the_sponsor_signature() {
    let (env, contract_id, token_address, sponsor, signing_key) = setup();
    let client = VoucherContractClient::new(&env, &contract_id);
    client.create(&801, &sponsor, &token_address, &1_000, &10_000, &claim_key(&env, &signing_key));

    // Turn off mocked auth: nobody has signed for the sponsor.
    env.set_auths(&[]);
    assert!(client.try_cancel(&801).is_err());
    assert_eq!(client.get_voucher(&801).status, VoucherStatus::Open);
}

#[test]
fn claimed_voucher_cannot_be_cancelled() {
    let (env, contract_id, token_address, sponsor, signing_key) = setup();
    let client = VoucherContractClient::new(&env, &contract_id);
    client.create(&802, &sponsor, &token_address, &1_000, &10_000, &claim_key(&env, &signing_key));
    let recipient = Address::generate(&env);
    let signature = signed_claim(&env, &client, &signing_key, 802, &recipient);
    client.claim(&802, &recipient, &signature);
    assert_eq!(client.try_cancel(&802), Err(Ok(Error::AlreadyClaimed)));
}

#[test]
fn cancel_batch_skips_claimed_and_other_sponsors_vouchers() {
    let (env, contract_id, token_address, sponsor, _) = setup();
    let client = VoucherContractClient::new(&env, &contract_id);
    let token = soroban_sdk::token::StellarAssetClient::new(&env, &token_address);
    let (a, key_a) = entry(&env, 900, 1_000, 1);
    let (b, _) = entry(&env, 901, 2_000, 2);
    let (c, _) = entry(&env, 902, 3_000, 3);
    client.create_batch(&sponsor, &token_address, &10_000, &vec![&env, a, b, c]);

    let other = Address::generate(&env);
    token.mint(&other, &500);
    let (d, _) = entry(&env, 903, 500, 4);
    client.create_batch(&other, &token_address, &10_000, &vec![&env, d]);

    let alice = Address::generate(&env);
    let sig_a = signed_claim(&env, &client, &key_a, 900, &alice);
    client.claim(&900, &alice, &sig_a);

    // 900 is claimed, 903 belongs to another sponsor, 999 does not exist.
    assert_eq!(client.cancel_batch(&sponsor, &vec![&env, 900, 901, 902, 903, 999]), 2);
    assert_eq!(token.balance(&sponsor), 9_000);
    assert_eq!(client.get_voucher(&901).status, VoucherStatus::Cancelled);
    assert_eq!(client.get_voucher(&903).status, VoucherStatus::Open);
    assert_eq!(token.balance(&contract_id), 500);
}
