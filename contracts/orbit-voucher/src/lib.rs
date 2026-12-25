#![no_std]
#[cfg(test)]
extern crate std;

use soroban_sdk::xdr::ToXdr;
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, Bytes,
    BytesN, Env, Vec,
};

/// Most vouchers one `create_batch`, `refund_batch` or `get_vouchers` call
/// handles. Keeps every call inside Soroban's per-transaction resource limits.
pub const MAX_BATCH: u32 = 20;

const TTL_THRESHOLD: u32 = 100;
const TTL_EXTEND_TO: u32 = 6_307_200;

#[contract]
pub struct VoucherContract;

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum VoucherStatus {
    Open = 0,
    Claimed = 1,
    Refunded = 2,
    Cancelled = 3,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Voucher {
    pub sponsor: Address,
    pub token: Address,
    pub amount: i128,
    pub expires_at: u64,
    pub claim_key: BytesN<32>,
    pub status: VoucherStatus,
}

/// One voucher inside a batch: its id, amount and the public claim key.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BatchEntry {
    pub id: u64,
    pub amount: i128,
    pub claim_key: BytesN<32>,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Voucher(u64),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    InvalidAmount = 1,
    InvalidExpiry = 2,
    MissingVoucher = 3,
    AlreadyClaimed = 4,
    Expired = 5,
    NotExpired = 6,
    VoucherExists = 7,
    AlreadyRefunded = 8,
    EmptyBatch = 9,
    BatchTooLarge = 10,
    AmountOverflow = 11,
    Cancelled = 12,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VoucherCreated {
    #[topic]
    pub id: u64,
    #[topic]
    pub sponsor: Address,
    pub token: Address,
    pub amount: i128,
    pub expires_at: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VoucherClaimed {
    #[topic]
    pub id: u64,
    #[topic]
    pub recipient: Address,
    pub token: Address,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VoucherRefunded {
    #[topic]
    pub id: u64,
    #[topic]
    pub sponsor: Address,
    pub token: Address,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VoucherCancelled {
    #[topic]
    pub id: u64,
    #[topic]
    pub sponsor: Address,
    pub token: Address,
    pub amount: i128,
}

/// Rejects a voucher that is no longer open.
fn ensure_open(voucher: &Voucher) -> Result<(), Error> {
    match voucher.status {
        VoucherStatus::Open => Ok(()),
        VoucherStatus::Claimed => Err(Error::AlreadyClaimed),
        VoucherStatus::Refunded => Err(Error::AlreadyRefunded),
        VoucherStatus::Cancelled => Err(Error::Cancelled),
    }
}

fn load(env: &Env, id: u64) -> Result<Voucher, Error> {
    env.storage()
        .persistent()
        .get(&DataKey::Voucher(id))
        .ok_or(Error::MissingVoucher)
}

fn save(env: &Env, id: u64, voucher: &Voucher) {
    let key = DataKey::Voucher(id);
    env.storage().persistent().set(&key, voucher);
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

/// Validates and stores one voucher without moving funds. The caller transfers
/// the total into the contract.
fn record(
    env: &Env,
    id: u64,
    sponsor: &Address,
    token_address: &Address,
    amount: i128,
    expires_at: u64,
    claim_key: BytesN<32>,
) -> Result<(), Error> {
    if amount <= 0 {
        return Err(Error::InvalidAmount);
    }
    if env.storage().persistent().has(&DataKey::Voucher(id)) {
        return Err(Error::VoucherExists);
    }
    save(
        env,
        id,
        &Voucher {
            sponsor: sponsor.clone(),
            token: token_address.clone(),
            amount,
            expires_at,
            claim_key,
            status: VoucherStatus::Open,
        },
    );
    VoucherCreated {
        id,
        sponsor: sponsor.clone(),
        token: token_address.clone(),
        amount,
        expires_at,
    }
    .publish(env);
    Ok(())
}

fn check_expiry(env: &Env, expires_at: u64) -> Result<(), Error> {
    if expires_at <= env.ledger().timestamp() {
        return Err(Error::InvalidExpiry);
    }
    Ok(())
}

#[contractimpl]
impl VoucherContract {
    /// Locks tokens and creates a voucher. `claim_key` is the public half of a
    /// one-time Ed25519 key whose secret is kept in the claim link by the app.
    pub fn create(
        env: Env,
        id: u64,
        sponsor: Address,
        token_address: Address,
        amount: i128,
        expires_at: u64,
        claim_key: BytesN<32>,
    ) -> Result<u64, Error> {
        sponsor.require_auth();
        check_expiry(&env, expires_at)?;
        record(&env, id, &sponsor, &token_address, amount, expires_at, claim_key)?;
        token::Client::new(&env, &token_address).transfer(
            &sponsor,
            &env.current_contract_address(),
            &amount,
        );
        Ok(id)
    }

    /// Creates up to `MAX_BATCH` vouchers that share a sponsor, token and
    /// expiry, with one transfer of their total. All or nothing: any invalid
    /// entry fails the whole batch. Returns the total locked.
    pub fn create_batch(
        env: Env,
        sponsor: Address,
        token_address: Address,
        expires_at: u64,
        entries: Vec<BatchEntry>,
    ) -> Result<i128, Error> {
        sponsor.require_auth();
        if entries.is_empty() {
            return Err(Error::EmptyBatch);
        }
        if entries.len() > MAX_BATCH {
            return Err(Error::BatchTooLarge);
        }
        check_expiry(&env, expires_at)?;
        let mut total: i128 = 0;
        for entry in entries.iter() {
            record(
                &env,
                entry.id,
                &sponsor,
                &token_address,
                entry.amount,
                expires_at,
                entry.claim_key,
            )?;
            total = total
                .checked_add(entry.amount)
                .ok_or(Error::AmountOverflow)?;
        }
        token::Client::new(&env, &token_address).transfer(
            &sponsor,
            &env.current_contract_address(),
            &total,
        );
        Ok(total)
    }

    /// The exact bytes the voucher key signs to authorize a claim to
    /// `recipient`. Binding the recipient means a copied transaction cannot
    /// redirect the funds to another account.
    pub fn claim_message(env: Env, id: u64, recipient: Address) -> Bytes {
        let mut message = Bytes::from_slice(&env, b"ORBIT_VOUCHER_CLAIM_V1");
        message.append(&Bytes::from_array(&env, &id.to_be_bytes()));
        message.append(&recipient.to_xdr(&env));
        message
    }

    pub fn claim(
        env: Env,
        id: u64,
        recipient: Address,
        signature: BytesN<64>,
    ) -> Result<(), Error> {
        let mut voucher = load(&env, id)?;
        ensure_open(&voucher)?;
        if env.ledger().timestamp() >= voucher.expires_at {
            return Err(Error::Expired);
        }

        let message = Self::claim_message(env.clone(), id, recipient.clone());
        env.crypto()
            .ed25519_verify(&voucher.claim_key, &message, &signature);

        voucher.status = VoucherStatus::Claimed;
        save(&env, id, &voucher);
        token::Client::new(&env, &voucher.token).transfer(
            &env.current_contract_address(),
            &recipient,
            &voucher.amount,
        );
        VoucherClaimed {
            id,
            recipient,
            token: voucher.token,
            amount: voucher.amount,
        }
        .publish(&env);
        Ok(())
    }

    /// Returns an expired, open voucher to its sponsor. Anyone may call it:
    /// the funds can only go back to the sponsor.
    pub fn refund(env: Env, id: u64) -> Result<(), Error> {
        let mut voucher = load(&env, id)?;
        ensure_open(&voucher)?;
        if env.ledger().timestamp() < voucher.expires_at {
            return Err(Error::NotExpired);
        }
        Self::pay_back(&env, id, &mut voucher, VoucherStatus::Refunded);
        Ok(())
    }

    /// Refunds every voucher in `ids` that is open and expired, and skips the
    /// rest (claimed, refunded, still live or missing), so a sponsor can sweep
    /// a whole batch in one call. Returns how many were refunded.
    pub fn refund_batch(env: Env, ids: Vec<u64>) -> Result<u32, Error> {
        if ids.is_empty() {
            return Err(Error::EmptyBatch);
        }
        if ids.len() > MAX_BATCH {
            return Err(Error::BatchTooLarge);
        }
        let now = env.ledger().timestamp();
        let mut refunded = 0u32;
        for id in ids.iter() {
            let Ok(mut voucher) = load(&env, id) else { continue };
            if voucher.status != VoucherStatus::Open || now < voucher.expires_at {
                continue;
            }
            Self::pay_back(&env, id, &mut voucher, VoucherStatus::Refunded);
            refunded += 1;
        }
        Ok(refunded)
    }

    /// Lets the sponsor take back an open voucher at any time, before or
    /// after expiry: the remedy for a leaked or mistaken link.
    pub fn cancel(env: Env, id: u64) -> Result<(), Error> {
        let mut voucher = load(&env, id)?;
        voucher.sponsor.require_auth();
        ensure_open(&voucher)?;
        Self::pay_back(&env, id, &mut voucher, VoucherStatus::Cancelled);
        Ok(())
    }

    /// Cancels every open voucher in `ids` that `sponsor` funded, with one
    /// sponsor signature. Skips the rest (claimed, closed, someone else's or
    /// missing). Returns how many were cancelled.
    pub fn cancel_batch(env: Env, sponsor: Address, ids: Vec<u64>) -> Result<u32, Error> {
        sponsor.require_auth();
        if ids.is_empty() {
            return Err(Error::EmptyBatch);
        }
        if ids.len() > MAX_BATCH {
            return Err(Error::BatchTooLarge);
        }
        let mut cancelled = 0u32;
        for id in ids.iter() {
            let Ok(mut voucher) = load(&env, id) else { continue };
            if voucher.status != VoucherStatus::Open || voucher.sponsor != sponsor {
                continue;
            }
            Self::pay_back(&env, id, &mut voucher, VoucherStatus::Cancelled);
            cancelled += 1;
        }
        Ok(cancelled)
    }

    pub fn get_voucher(env: Env, id: u64) -> Result<Voucher, Error> {
        load(&env, id)
    }

    /// Reads up to `MAX_BATCH` vouchers at once; a missing id gives `None`.
    pub fn get_vouchers(env: Env, ids: Vec<u64>) -> Result<Vec<Option<Voucher>>, Error> {
        if ids.len() > MAX_BATCH {
            return Err(Error::BatchTooLarge);
        }
        let mut out = Vec::new(&env);
        for id in ids.iter() {
            out.push_back(load(&env, id).ok());
        }
        Ok(out)
    }
}

impl VoucherContract {
    /// Closes an open voucher with `status` and returns its funds to the sponsor.
    fn pay_back(env: &Env, id: u64, voucher: &mut Voucher, status: VoucherStatus) {
        voucher.status = status;
        save(env, id, voucher);
        token::Client::new(env, &voucher.token).transfer(
            &env.current_contract_address(),
            &voucher.sponsor,
            &voucher.amount,
        );
        let (sponsor, token, amount) = (voucher.sponsor.clone(), voucher.token.clone(), voucher.amount);
        if status == VoucherStatus::Cancelled {
            VoucherCancelled { id, sponsor, token, amount }.publish(env);
        } else {
            VoucherRefunded { id, sponsor, token, amount }.publish(env);
        }
    }
}

mod test;
