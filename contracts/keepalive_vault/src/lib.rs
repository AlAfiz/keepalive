#![no_std]
//! `KeepAliveVault` — Pre-funded native-XLM (SAC) TTL renewal policy & permissionless keeper
//! bounty vault built for Stellar Protocol 30 ("Bell").
//!
//! ## Protocol Boundaries (Honest Design)
//! - Uses Protocol 26 CAP-78 `env.deployer().extend_ttl_with_limits(...)` to extend a registered
//!   target contract's **instance**, **Wasm code**, and **Protocol 28 CAP-85 external executable
//!   reference** entries within bounded `min_extension` / `max_extension` limits.
//! - Cross-contract calls **cannot** extend another contract's arbitrary persistent `ContractData`
//!   keys; those must be extended off-chain via `ExtendFootprintTTLOp` (or restored via
//!   `RestoreFootprintOp` if already archived).
//! - Because `get_ttl()` is `testutils`-only and unavailable in production Wasm, safety against
//!   keeper drain is enforced on-chain via CAP-78 bounds + `cooldown_ledgers` + fixed
//!   `bounty_per_renew` + pre-funded `budget_remaining`, while self-extending vault storage via
//!   CAP-78 so the vault itself cannot silently expire.

pub mod types;

use soroban_sdk::{contract, contractimpl, token, Address, Env, Vec};

pub use types::{
    DataKey, Error, Policy, PolicyCreated, PolicyFunded, PolicyPauseChanged, PolicyRenewed,
    PolicyUpdated, PolicyWithdrawn, VaultInitialized,
};

/// Vault self-preservation CAP-78 TTL parameters (~30 days target at ~5s/ledger = 17,280/day).
const VAULT_TTL_EXTEND_TO: u32 = 518_400;
const VAULT_TTL_MIN_EXTENSION: u32 = 17_280;
const VAULT_TTL_MAX_EXTENSION: u32 = 518_400;

/// Maximum policies returned per paginated `list_policies` call to prevent unbounded scans.
const MAX_PAGE_LIMIT: u32 = 50;

#[contract]
pub struct KeepAliveVault;

#[contractimpl]
impl KeepAliveVault {
    /// Initializes the vault with an administrator and the native XLM Stellar Asset Contract (SAC).
    ///
    /// Fails closed with `Error::AlreadyInitialized` if called more than once.
    pub fn initialize(env: Env, admin: Address, xlm_token: Address) -> Result<(), Error> {
        if env.storage().instance().has(&DataKey::XlmToken) {
            return Err(Error::AlreadyInitialized);
        }

        admin.require_auth();

        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::XlmToken, &xlm_token);
        env.storage().instance().set(&DataKey::PolicyCount, &0u64);

        Self::extend_vault_instance(&env);

        VaultInitialized { admin, xlm_token }.publish(&env);
        Ok(())
    }

    /// Creates a new TTL renewal policy targeting `target`, optionally pre-funding it with
    /// `initial_deposit` stroops of native XLM (SAC).
    #[allow(clippy::too_many_arguments)]
    pub fn create_policy(
        env: Env,
        owner: Address,
        target: Address,
        extend_to: u32,
        min_extension: u32,
        max_extension: u32,
        cooldown_ledgers: u32,
        bounty_per_renew: i128,
        initial_deposit: i128,
    ) -> Result<u64, Error> {
        let xlm_token = Self::require_xlm_token(&env)?;

        Self::validate_policy_params(
            extend_to,
            min_extension,
            max_extension,
            cooldown_ledgers,
            bounty_per_renew,
        )?;
        if initial_deposit < 0 {
            return Err(Error::InvalidAmount);
        }

        owner.require_auth();

        if initial_deposit > 0 {
            let xlm = token::Client::new(&env, &xlm_token);
            let vault_addr = env.current_contract_address();
            xlm.transfer(&owner, &vault_addr, &initial_deposit);
        }

        let current_count: u64 = env
            .storage()
            .instance()
            .get(&DataKey::PolicyCount)
            .unwrap_or(0);
        let policy_id = current_count.checked_add(1).ok_or(Error::MathOverflow)?;

        let policy = Policy {
            id: policy_id,
            owner: owner.clone(),
            target: target.clone(),
            extend_to,
            min_extension,
            max_extension,
            cooldown_ledgers,
            bounty_per_renew,
            budget_remaining: initial_deposit,
            last_renew_ledger: 0,
            has_renewed: false,
            total_renewals: 0,
            paused: false,
        };

        let key = DataKey::Policy(policy_id);
        env.storage().persistent().set(&key, &policy);
        env.storage()
            .instance()
            .set(&DataKey::PolicyCount, &policy_id);

        Self::extend_vault_instance(&env);
        Self::extend_policy_entry(&env, &key);

        PolicyCreated {
            policy_id,
            owner,
            target,
            extend_to,
            min_extension,
            max_extension,
            cooldown_ledgers,
            bounty_per_renew,
            budget_remaining: initial_deposit,
        }
        .publish(&env);

        Ok(policy_id)
    }

    /// Permissionlessly funds an existing policy's XLM budget. Any sponsor address may call this.
    pub fn fund_policy(
        env: Env,
        policy_id: u64,
        from: Address,
        amount: i128,
    ) -> Result<i128, Error> {
        let xlm_token = Self::require_xlm_token(&env)?;
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }

        let key = DataKey::Policy(policy_id);
        let mut policy: Policy = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(Error::PolicyNotFound)?;

        from.require_auth();

        let xlm = token::Client::new(&env, &xlm_token);
        let vault_addr = env.current_contract_address();
        xlm.transfer(&from, &vault_addr, &amount);

        policy.budget_remaining = policy
            .budget_remaining
            .checked_add(amount)
            .ok_or(Error::MathOverflow)?;

        env.storage().persistent().set(&key, &policy);
        Self::extend_vault_instance(&env);
        Self::extend_policy_entry(&env, &key);

        PolicyFunded {
            policy_id,
            from,
            amount,
            budget_remaining: policy.budget_remaining,
        }
        .publish(&env);

        Ok(policy.budget_remaining)
    }

    /// Permissionless keeper entrypoint. Extends the target contract's instance, Wasm code, and
    /// CAP-85 executable reference TTL using CAP-78 `extend_ttl_with_limits` and pays the fixed
    /// XLM bounty to `keeper`.
    pub fn renew(env: Env, policy_id: u64, keeper: Address) -> Result<i128, Error> {
        let xlm_token = Self::require_xlm_token(&env)?;

        let key = DataKey::Policy(policy_id);
        let mut policy: Policy = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(Error::PolicyNotFound)?;

        if policy.paused {
            return Err(Error::PolicyPaused);
        }

        if policy.budget_remaining < policy.bounty_per_renew {
            return Err(Error::InsufficientBudget);
        }

        let current_ledger = env.ledger().sequence();
        if policy.has_renewed {
            let next_allowed_ledger = policy
                .last_renew_ledger
                .checked_add(policy.cooldown_ledgers)
                .ok_or(Error::MathOverflow)?;
            if current_ledger < next_allowed_ledger {
                return Err(Error::CooldownActive);
            }
        }

        keeper.require_auth();

        // Protocol 26 CAP-78 bounded extension (also covers Protocol 28 CAP-85 external ref).
        env.deployer().extend_ttl_with_limits(
            policy.target.clone(),
            policy.extend_to,
            policy.min_extension,
            policy.max_extension,
        );

        let bounty = policy.bounty_per_renew;
        policy.budget_remaining = policy
            .budget_remaining
            .checked_sub(bounty)
            .ok_or(Error::MathOverflow)?;
        policy.last_renew_ledger = current_ledger;
        policy.has_renewed = true;
        policy.total_renewals = policy
            .total_renewals
            .checked_add(1)
            .ok_or(Error::MathOverflow)?;

        env.storage().persistent().set(&key, &policy);
        Self::extend_vault_instance(&env);
        Self::extend_policy_entry(&env, &key);

        let xlm = token::Client::new(&env, &xlm_token);
        xlm.transfer(&env.current_contract_address(), &keeper, &bounty);

        PolicyRenewed {
            policy_id,
            target: policy.target,
            keeper,
            bounty_paid: bounty,
            budget_remaining: policy.budget_remaining,
            ledger: current_ledger,
            total_renewals: policy.total_renewals,
        }
        .publish(&env);

        Ok(bounty)
    }

    /// Owner-only pause / unpause switch for a policy.
    pub fn pause(env: Env, policy_id: u64, paused: bool) -> Result<(), Error> {
        Self::require_xlm_token(&env)?;

        let key = DataKey::Policy(policy_id);
        let mut policy: Policy = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(Error::PolicyNotFound)?;

        policy.owner.require_auth();

        policy.paused = paused;
        env.storage().persistent().set(&key, &policy);
        Self::extend_vault_instance(&env);
        Self::extend_policy_entry(&env, &key);

        PolicyPauseChanged {
            policy_id,
            owner: policy.owner,
            paused,
        }
        .publish(&env);

        Ok(())
    }

    /// Owner-only parameter update. Re-validates every CAP-78, cooldown, and bounty invariant.
    pub fn update_policy(
        env: Env,
        policy_id: u64,
        extend_to: u32,
        min_extension: u32,
        max_extension: u32,
        cooldown_ledgers: u32,
        bounty_per_renew: i128,
    ) -> Result<(), Error> {
        Self::require_xlm_token(&env)?;

        let key = DataKey::Policy(policy_id);
        let mut policy: Policy = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(Error::PolicyNotFound)?;

        policy.owner.require_auth();

        Self::validate_policy_params(
            extend_to,
            min_extension,
            max_extension,
            cooldown_ledgers,
            bounty_per_renew,
        )?;

        policy.extend_to = extend_to;
        policy.min_extension = min_extension;
        policy.max_extension = max_extension;
        policy.cooldown_ledgers = cooldown_ledgers;
        policy.bounty_per_renew = bounty_per_renew;

        env.storage().persistent().set(&key, &policy);
        Self::extend_vault_instance(&env);
        Self::extend_policy_entry(&env, &key);

        PolicyUpdated {
            policy_id,
            owner: policy.owner,
            extend_to,
            min_extension,
            max_extension,
            cooldown_ledgers,
            bounty_per_renew,
        }
        .publish(&env);

        Ok(())
    }

    /// Owner-only withdrawal of unused XLM budget back to `policy.owner`.
    pub fn withdraw(env: Env, policy_id: u64, amount: i128) -> Result<i128, Error> {
        let xlm_token = Self::require_xlm_token(&env)?;

        let key = DataKey::Policy(policy_id);
        let mut policy: Policy = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(Error::PolicyNotFound)?;

        policy.owner.require_auth();

        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if amount > policy.budget_remaining {
            return Err(Error::InsufficientBudget);
        }

        policy.budget_remaining = policy
            .budget_remaining
            .checked_sub(amount)
            .ok_or(Error::MathOverflow)?;

        env.storage().persistent().set(&key, &policy);
        Self::extend_vault_instance(&env);
        Self::extend_policy_entry(&env, &key);

        let xlm = token::Client::new(&env, &xlm_token);
        xlm.transfer(&env.current_contract_address(), &policy.owner, &amount);

        PolicyWithdrawn {
            policy_id,
            owner: policy.owner,
            amount,
            budget_remaining: policy.budget_remaining,
        }
        .publish(&env);

        Ok(policy.budget_remaining)
    }

    /// Returns a single policy by its 1-based ID.
    pub fn get_policy(env: Env, policy_id: u64) -> Result<Policy, Error> {
        Self::require_xlm_token(&env)?;
        env.storage()
            .persistent()
            .get(&DataKey::Policy(policy_id))
            .ok_or(Error::PolicyNotFound)
    }

    /// Returns the total number of policies created in this vault.
    pub fn get_policy_count(env: Env) -> u64 {
        env.storage()
            .instance()
            .get(&DataKey::PolicyCount)
            .unwrap_or(0)
    }

    /// Returns the configured native XLM SAC address.
    pub fn get_xlm_token(env: Env) -> Result<Address, Error> {
        Self::require_xlm_token(&env)
    }

    /// Returns the vault administrator address.
    pub fn get_admin(env: Env) -> Result<Address, Error> {
        env.storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(Error::NotInitialized)
    }

    /// Returns a bounded page of policies starting from `start_id` (1-based), capped at 50 items.
    pub fn list_policies(env: Env, start_id: u64, limit: u32) -> Vec<Policy> {
        let mut results: Vec<Policy> = Vec::new(&env);
        let count = Self::get_policy_count(env.clone());
        if count == 0 || limit == 0 {
            return results;
        }

        let effective_start = if start_id == 0 { 1 } else { start_id };
        if effective_start > count {
            return results;
        }

        let capped_limit = if limit > MAX_PAGE_LIMIT {
            MAX_PAGE_LIMIT
        } else {
            limit
        };

        let mut id = effective_start;
        let mut fetched: u32 = 0;
        while id <= count && fetched < capped_limit {
            if let Some(policy) = env
                .storage()
                .persistent()
                .get::<DataKey, Policy>(&DataKey::Policy(id))
            {
                results.push_back(policy);
            }
            fetched += 1;
            match id.checked_add(1) {
                Some(next) => id = next,
                None => break,
            }
        }

        results
    }

    // --- Internal helpers ---

    fn require_xlm_token(env: &Env) -> Result<Address, Error> {
        env.storage()
            .instance()
            .get(&DataKey::XlmToken)
            .ok_or(Error::NotInitialized)
    }

    fn validate_policy_params(
        extend_to: u32,
        min_extension: u32,
        max_extension: u32,
        cooldown_ledgers: u32,
        bounty_per_renew: i128,
    ) -> Result<(), Error> {
        if min_extension == 0 || max_extension < min_extension || extend_to < max_extension {
            return Err(Error::InvalidExtensionWindow);
        }
        if cooldown_ledgers == 0 {
            return Err(Error::InvalidCooldown);
        }
        if bounty_per_renew <= 0 {
            return Err(Error::InvalidBounty);
        }
        Ok(())
    }

    fn extend_vault_instance(env: &Env) {
        env.storage().instance().extend_ttl_with_limits(
            VAULT_TTL_EXTEND_TO,
            VAULT_TTL_MIN_EXTENSION,
            VAULT_TTL_MAX_EXTENSION,
        );
    }

    fn extend_policy_entry(env: &Env, key: &DataKey) {
        env.storage().persistent().extend_ttl_with_limits(
            key,
            VAULT_TTL_EXTEND_TO,
            VAULT_TTL_MIN_EXTENSION,
            VAULT_TTL_MAX_EXTENSION,
        );
    }
}

#[cfg(test)]
mod test;
