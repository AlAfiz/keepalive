#![cfg(test)]

use super::*;
use soroban_sdk::{
    testutils::{
        storage::{Instance as _, Persistent as _},
        Address as _, Ledger as _,
    },
    Address, Env, String, Symbol,
};

#[test]
fn test_demo_target_instance_and_persistent_storage_ttls() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|li| {
        li.sequence_number = 50_000;
        li.min_persistent_entry_ttl = 4_096;
        li.max_entry_ttl = 3_110_400;
    });

    let admin = Address::generate(&env);
    let other = Address::generate(&env);
    let contract_id = env.register(DemoTarget, ());
    let client = DemoTargetClient::new(&env, &contract_id);

    let label = String::from_str(&env, "KeepAlive Live Demo Target");
    client.initialize(&admin, &label);
    assert_eq!(client.get_label(), Some(label));

    // Double init rejected
    assert_eq!(
        client.try_initialize(&admin, &String::from_str(&env, "dup")),
        Err(Ok(DemoError::AlreadyInitialized))
    );

    // Non-admin write rejected
    let key = Symbol::new(&env, "price_feed");
    assert_eq!(
        client.try_set_entry(&other, &key, &String::from_str(&env, "1.00")),
        Err(Ok(DemoError::Unauthorized))
    );

    // Admin writes persistent entry
    let count = client.set_entry(&admin, &key, &String::from_str(&env, "XLM/USD=0.25"));
    assert_eq!(count, 1);
    assert_eq!(client.get_heartbeat_count(), 1);
    assert_eq!(
        client.get_entry(&key),
        Some(String::from_str(&env, "XLM/USD=0.25"))
    );

    // Verify self CAP-78 instance and persistent extensions
    let inst_before = env.as_contract(&contract_id, || env.storage().instance().get_ttl());
    client.bump_self_instance(&100_000, &1_000, &20_000);
    let inst_after = env.as_contract(&contract_id, || env.storage().instance().get_ttl());
    assert_eq!(inst_after - inst_before, 20_000);

    let pers_before = env.as_contract(&contract_id, || {
        env.storage()
            .persistent()
            .get_ttl(&DemoKey::Entry(key.clone()))
    });
    client.bump_self_persistent(&key, &100_000, &1_000, &12_000);
    let pers_after = env.as_contract(&contract_id, || {
        env.storage()
            .persistent()
            .get_ttl(&DemoKey::Entry(key.clone()))
    });
    assert_eq!(pers_after - pers_before, 12_000);

    // Missing persistent key fails closed
    assert_eq!(
        client.try_bump_self_persistent(&Symbol::new(&env, "missing"), &100_000, &1_000, &12_000),
        Err(Ok(DemoError::EntryNotFound))
    );
}
