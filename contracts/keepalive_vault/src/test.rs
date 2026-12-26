#![cfg(test)]

use super::*;
use soroban_sdk::{
    contract, contractimpl,
    testutils::{
        storage::Instance as _, Address as _, Ledger as _, MockAuth, MockAuthInvoke,
    },
    token, Address, Env, IntoVal, Symbol,
};

/// Minimal mock target contract registered inside tests to verify cross-contract CAP-78 TTL
/// extensions without external dependencies.
#[contract]
pub struct MockTarget;

#[contractimpl]
impl MockTarget {
    pub fn touch(env: Env, val: u32) {
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "val"), &val);
    }
}

struct TestFixture<'a> {
    env: Env,
    admin: Address,
    owner: Address,
    sponsor: Address,
    keeper: Address,
    xlm_token_id: Address,
    vault_id: Address,
    target_id: Address,
    vault: KeepAliveVaultClient<'a>,
}

fn setup() -> TestFixture<'static> {
    let env = Env::default();
    env.mock_all_auths();

    // Set explicit deterministic ledger state so TTL math is exact and transparent.
    env.ledger().with_mut(|li| {
        li.sequence_number = 100_000;
        li.min_persistent_entry_ttl = 4_096;
        li.max_entry_ttl = 3_110_400;
    });

    let admin = Address::generate(&env);
    let owner = Address::generate(&env);
    let sponsor = Address::generate(&env);
    let keeper = Address::generate(&env);

    // Deploy native XLM SAC mock and mint Testnet-like stroops (1 XLM = 10_000_000 stroops).
    let sac = env.register_stellar_asset_contract_v2(admin.clone());
    let xlm_token_id = sac.address();
    let xlm_admin = token::StellarAssetClient::new(&env, &xlm_token_id);
    xlm_admin.mint(&owner, &1_000_000_000); // 100 XLM
    xlm_admin.mint(&sponsor, &500_000_000); // 50 XLM

    let vault_id = env.register(KeepAliveVault, ());
    let target_id = env.register(MockTarget, ());

    // Touch target so its instance entry is live on ledger 100_000 (initial TTL = 4_095).
    MockTargetClient::new(&env, &target_id).touch(&42);

    // Leak env reference cleanly for ergonomic client handle inside test fixture.
    let vault = KeepAliveVaultClient::new(&env, &vault_id);
    vault.initialize(&admin, &xlm_token_id);

    // SAFETY: Each test creates an isolated Env; we only return owned structs plus re-created client.
    let leaked_env: &'static Env = Box::leak(Box::new(env.clone()));
    let static_vault = KeepAliveVaultClient::new(leaked_env, &vault_id);

    TestFixture {
        env,
        admin,
        owner,
        sponsor,
        keeper,
        xlm_token_id,
        vault_id,
        target_id,
        vault: static_vault,
    }
}

extern crate std;
use std::boxed::Box;

fn read_instance_ttl(env: &Env, contract_id: &Address) -> u32 {
    env.as_contract(contract_id, || env.storage().instance().get_ttl())
}

#[test]
fn test_double_initialize_rejected() {
    let f = setup();
    let res = f.vault.try_initialize(&f.admin, &f.xlm_token_id);
    assert_eq!(res, Err(Ok(Error::AlreadyInitialized)));
}

#[test]
fn test_happy_path_create_fund_renew_and_list() {
    let f = setup();
    let xlm = token::Client::new(&f.env, &f.xlm_token_id);

    let initial_target_ttl = read_instance_ttl(&f.env, &f.target_id);
    let initial_keeper_bal = xlm.balance(&f.keeper);
    let initial_owner_bal = xlm.balance(&f.owner);

    // 1. Owner creates policy with 5 XLM initial deposit and 2 XLM bounty per renewal.
    let policy_id = f.vault.create_policy(
        &f.owner,
        &f.target_id,
        &200_000,    // extend_to
        &1_000,      // min_extension
        &100_000,    // max_extension
        &100,        // cooldown_ledgers
        &20_000_000, // bounty_per_renew (2 XLM)
        &50_000_000, // initial_deposit (5 XLM)
    );
    assert_eq!(policy_id, 1);
    assert_eq!(f.vault.get_policy_count(), 1);
    assert_eq!(xlm.balance(&f.owner), initial_owner_bal - 50_000_000);
    assert_eq!(xlm.balance(&f.vault_id), 50_000_000);

    // 2. Permissionless 3rd-party sponsor tops up the policy with 3 XLM.
    let new_budget = f.vault.fund_policy(&policy_id, &f.sponsor, &30_000_000);
    assert_eq!(new_budget, 80_000_000);
    assert_eq!(xlm.balance(&f.vault_id), 80_000_000);

    // 3. Permissionless keeper executes renewal (first renewal succeeds immediately).
    let paid = f.vault.renew(&policy_id, &f.keeper);
    assert_eq!(paid, 20_000_000);
    assert_eq!(xlm.balance(&f.keeper), initial_keeper_bal + 20_000_000);
    assert_eq!(xlm.balance(&f.vault_id), 60_000_000);

    let policy = f.vault.get_policy(&policy_id);
    assert_eq!(policy.budget_remaining, 60_000_000);
    assert_eq!(policy.total_renewals, 1);
    assert!(policy.has_renewed);
    assert_eq!(policy.last_renew_ledger, 100_000);

    // Target TTL strictly increased via CAP-78.
    let new_target_ttl = read_instance_ttl(&f.env, &f.target_id);
    assert!(new_target_ttl > initial_target_ttl);

    // Paginated listing returns the policy cleanly.
    let page = f.vault.list_policies(&1, &10);
    assert_eq!(page.len(), 1);
    assert_eq!(page.get(0).unwrap().id, 1);

    // Owner withdraws exact remaining balance.
    let rem = f.vault.withdraw(&policy_id, &60_000_000);
    assert_eq!(rem, 0);
    assert_eq!(xlm.balance(&f.vault_id), 0);
}

// ============================================================================
// ADVERSARIAL "JUDGE MODE" — 7 PROVEN FAIL-CLOSED CHECKS
// ============================================================================

/// Judge Check #1: Renew during active cooldown fails closed with `CooldownActive`.
#[test]
fn judge_1_renew_during_cooldown_fails_closed() {
    let f = setup();
    let policy_id = f.vault.create_policy(
        &f.owner,
        &f.target_id,
        &200_000,
        &1_000,
        &50_000,
        &500, // cooldown_ledgers
        &10_000_000,
        &50_000_000,
    );

    // First renewal at ledger 100_000 succeeds.
    assert_eq!(f.vault.renew(&policy_id, &f.keeper), 10_000_000);

    // Advance 499 ledgers (still inside 500-ledger cooldown) -> MUST reject.
    f.env.ledger().with_mut(|li| li.sequence_number += 499);
    let err = f.vault.try_renew(&policy_id, &f.keeper);
    assert_eq!(err, Err(Ok(Error::CooldownActive)));

    // Advance 1 more ledger (100_500 == last + cooldown) -> succeeds.
    f.env.ledger().with_mut(|li| li.sequence_number += 1);
    assert_eq!(f.vault.renew(&policy_id, &f.keeper), 10_000_000);
}

/// Judge Check #2: Renew while paused fails closed with `PolicyPaused`.
#[test]
fn judge_2_renew_while_paused_fails_closed() {
    let f = setup();
    let policy_id = f.vault.create_policy(
        &f.owner,
        &f.target_id,
        &200_000,
        &1_000,
        &50_000,
        &100,
        &10_000_000,
        &50_000_000,
    );

    f.vault.pause(&policy_id, &true);
    let err = f.vault.try_renew(&policy_id, &f.keeper);
    assert_eq!(err, Err(Ok(Error::PolicyPaused)));

    // Unpausing restores keeper execution.
    f.vault.pause(&policy_id, &false);
    assert_eq!(f.vault.renew(&policy_id, &f.keeper), 10_000_000);
}

/// Judge Check #3: Renew with `budget_remaining < bounty_per_renew` fails closed with `InsufficientBudget`.
#[test]
fn judge_3_renew_insufficient_budget_fails_closed() {
    let f = setup();
    let policy_id = f.vault.create_policy(
        &f.owner,
        &f.target_id,
        &200_000,
        &1_000,
        &50_000,
        &100,
        &25_000_000, // bounty = 2.5 XLM
        &20_000_000, // initial deposit = 2.0 XLM (< bounty)
    );

    let err = f.vault.try_renew(&policy_id, &f.keeper);
    assert_eq!(err, Err(Ok(Error::InsufficientBudget)));
}

/// Judge Check #4: Non-owner calling `withdraw()`, `pause()`, or `update_policy()` is rejected by host auth.
#[test]
fn judge_4_non_owner_admin_actions_rejected() {
    let env = Env::default();
    env.ledger().with_mut(|li| {
        li.sequence_number = 100_000;
        li.min_persistent_entry_ttl = 4_096;
        li.max_entry_ttl = 3_110_400;
    });

    let admin = Address::generate(&env);
    let owner = Address::generate(&env);
    let attacker = Address::generate(&env);

    let sac = env.register_stellar_asset_contract_v2(admin.clone());
    let xlm_id = sac.address();
    let vault_id = env.register(KeepAliveVault, ());
    let target_id = env.register(MockTarget, ());
    let vault = KeepAliveVaultClient::new(&env, &vault_id);

    // Initialize & create policy with mocked auths for setup only.
    env.mock_all_auths();
    token::StellarAssetClient::new(&env, &xlm_id).mint(&owner, &100_000_000);
    vault.initialize(&admin, &xlm_id);
    let policy_id = vault.create_policy(
        &owner,
        &target_id,
        &200_000,
        &1_000,
        &50_000,
        &100,
        &10_000_000,
        &50_000_000,
    );

    // Clear all mocked auths and ONLY mock `attacker` — every owner-gated call MUST fail!
    env.set_auths(&[]);

    let withdraw_res = vault
        .mock_auths(&[MockAuth {
            address: &attacker,
            invoke: &MockAuthInvoke {
                contract: &vault_id,
                fn_name: "withdraw",
                args: (policy_id, 10_000_000i128).into_val(&env),
                sub_invokes: &[],
            },
        }])
        .try_withdraw(&policy_id, &10_000_000);
    assert!(withdraw_res.is_err());

    let pause_res = vault
        .mock_auths(&[MockAuth {
            address: &attacker,
            invoke: &MockAuthInvoke {
                contract: &vault_id,
                fn_name: "pause",
                args: (policy_id, true).into_val(&env),
                sub_invokes: &[],
            },
        }])
        .try_pause(&policy_id, &true);
    assert!(pause_res.is_err());

    let update_res = vault
        .mock_auths(&[MockAuth {
            address: &attacker,
            invoke: &MockAuthInvoke {
                contract: &vault_id,
                fn_name: "update_policy",
                args: (
                    policy_id,
                    250_000u32,
                    1_000u32,
                    50_000u32,
                    100u32,
                    10_000_000i128,
                )
                    .into_val(&env),
                sub_invokes: &[],
            },
        }])
        .try_update_policy(&policy_id, &250_000, &1_000, &50_000, &100, &10_000_000);
    assert!(update_res.is_err());
}

/// Judge Check #5: Invalid extension windows (`min == 0`, `max < min`, `extend_to < max`) fail closed.
#[test]
fn judge_5_invalid_extension_window_fails_closed() {
    let f = setup();

    // min_extension == 0
    assert_eq!(
        f.vault.try_create_policy(
            &f.owner,
            &f.target_id,
            &100_000,
            &0,
            &50_000,
            &100,
            &10_000_000,
            &0
        ),
        Err(Ok(Error::InvalidExtensionWindow))
    );

    // max_extension < min_extension
    assert_eq!(
        f.vault.try_create_policy(
            &f.owner,
            &f.target_id,
            &100_000,
            &20_000,
            &10_000,
            &100,
            &10_000_000,
            &0
        ),
        Err(Ok(Error::InvalidExtensionWindow))
    );

    // extend_to < max_extension
    assert_eq!(
        f.vault.try_create_policy(
            &f.owner,
            &f.target_id,
            &40_000,
            &10_000,
            &50_000,
            &100,
            &10_000_000,
            &0
        ),
        Err(Ok(Error::InvalidExtensionWindow))
    );
}

/// Judge Check #6: Zero or negative bounty fails closed with `InvalidBounty`.
#[test]
fn judge_6_zero_or_negative_bounty_fails_closed() {
    let f = setup();

    assert_eq!(
        f.vault.try_create_policy(
            &f.owner,
            &f.target_id,
            &100_000,
            &1_000,
            &50_000,
            &100,
            &0, // zero bounty
            &0
        ),
        Err(Ok(Error::InvalidBounty))
    );

    assert_eq!(
        f.vault.try_create_policy(
            &f.owner,
            &f.target_id,
            &100_000,
            &1_000,
            &50_000,
            &100,
            &-1, // negative bounty
            &0
        ),
        Err(Ok(Error::InvalidBounty))
    );
}

/// Judge Check #7 (CAP-78 Bound Proof):
/// Requests a large `extend_to` (500_000 ledgers) with a strict `max_extension` (15_000 ledgers).
/// Proves via `env.as_contract(..., || env.storage().instance().get_ttl())` that the target's TTL
/// is bumped by **at most** `max_extension` (15_000 ledgers), never jumping all the way to 500_000!
#[test]
fn judge_7_cap78_max_extension_strictly_clamps_ttl_bump() {
    let f = setup();

    let ttl_before = read_instance_ttl(&f.env, &f.target_id);
    assert!(
        ttl_before < 50_000,
        "expected initial TTL < 50_000, got {ttl_before}"
    );

    let max_extension: u32 = 15_000;
    let extend_to: u32 = 500_000;

    let policy_id = f.vault.create_policy(
        &f.owner,
        &f.target_id,
        &extend_to,
        &1_000, // min_extension
        &max_extension,
        &10,
        &10_000_000,
        &50_000_000,
    );

    f.vault.renew(&policy_id, &f.keeper);

    let ttl_after = read_instance_ttl(&f.env, &f.target_id);
    let delta = ttl_after
        .checked_sub(ttl_before)
        .expect("TTL must not decrease");

    assert_eq!(
        delta, max_extension,
        "CAP-78 must clamp single-call TTL bump to max_extension={max_extension}, got delta={delta}"
    );
    assert!(
        ttl_after < extend_to,
        "TTL ({ttl_after}) must remain strictly below extend_to ({extend_to}) when clamped"
    );
}

/// Verifies CAP-78 `min_extension` no-op semantics when the target TTL is already close to
/// `extend_to`, while `cooldown_ledgers` still protects against rapid repeated keeper calls.
#[test]
fn test_cap78_min_extension_noop_and_cooldown_protection() {
    let f = setup();

    // Initial target TTL is 4_095. Ask for extend_to = 5_000 (delta needed = 905 < min_extension = 2_000).
    let ttl_before = read_instance_ttl(&f.env, &f.target_id);
    let policy_id = f.vault.create_policy(
        &f.owner,
        &f.target_id,
        &5_000, // extend_to
        &2_000, // min_extension > needed delta (905)
        &4_000, // max_extension
        &200,   // cooldown_ledgers
        &10_000_000,
        &50_000_000,
    );

    f.vault.renew(&policy_id, &f.keeper);
    let ttl_after = read_instance_ttl(&f.env, &f.target_id);

    // Host CAP-78 treated the extension as a no-op because required delta < min_extension.
    assert_eq!(ttl_after, ttl_before);

    // Immediate second call is blocked by cooldown_ledgers.
    assert_eq!(
        f.vault.try_renew(&policy_id, &f.keeper),
        Err(Ok(Error::CooldownActive))
    );
}

#[test]
fn test_update_policy_revalidates_invariants_and_withdraw_guards() {
    let f = setup();
    let policy_id = f.vault.create_policy(
        &f.owner,
        &f.target_id,
        &200_000,
        &1_000,
        &50_000,
        &100,
        &10_000_000,
        &50_000_000,
    );

    // Invalid update rejected
    assert_eq!(
        f.vault
            .try_update_policy(&policy_id, &200_000, &1_000, &50_000, &0, &10_000_000),
        Err(Ok(Error::InvalidCooldown))
    );

    // Valid update persists
    f.vault
        .update_policy(&policy_id, &300_000, &5_000, &60_000, &250, &15_000_000);
    let p = f.vault.get_policy(&policy_id);
    assert_eq!(p.extend_to, 300_000);
    assert_eq!(p.cooldown_ledgers, 250);
    assert_eq!(p.bounty_per_renew, 15_000_000);

    // Over-withdrawal and zero withdrawal rejected
    assert_eq!(
        f.vault.try_withdraw(&policy_id, &0),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(
        f.vault.try_withdraw(&policy_id, &50_000_001),
        Err(Ok(Error::InsufficientBudget))
    );
}
