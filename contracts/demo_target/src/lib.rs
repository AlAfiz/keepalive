#![no_std]
//! `DemoTarget` — Realistic Soroban target contract holding both instance storage and persistent
//! `ContractData` entries so operators and judges can observe live TTLs, CAP-78 cross-contract
//! renewals via `KeepAliveVault`, and off-chain `ExtendFootprintTTLOp` persistent key extensions.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, Address, Env, String,
    Symbol,
};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DemoKey {
    /// Contract owner/administrator (instance storage).
    Admin,
    /// Human-readable label for this demo target (instance storage).
    Label,
    /// Monotonic counter of state mutations (instance storage).
    HeartbeatCount,
    /// Named persistent `ContractData` slot (persistent storage — requires off-chain
    /// `ExtendFootprintTTLOp` or self-extension, NOT cross-contract `Deployer::extend_ttl`).
    Entry(Symbol),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum DemoError {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    Unauthorized = 3,
    EntryNotFound = 4,
    InvalidExtensionWindow = 5,
    MathOverflow = 6,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EntryUpdated {
    #[topic]
    pub key: Symbol,
    pub value: String,
    pub heartbeat_count: u32,
}

#[contract]
pub struct DemoTarget;

#[contractimpl]
impl DemoTarget {
    /// Initializes the demo contract with an admin and human-readable label.
    pub fn initialize(env: Env, admin: Address, label: String) -> Result<(), DemoError> {
        if env.storage().instance().has(&DemoKey::Admin) {
            return Err(DemoError::AlreadyInitialized);
        }
        admin.require_auth();

        env.storage().instance().set(&DemoKey::Admin, &admin);
        env.storage().instance().set(&DemoKey::Label, &label);
        env.storage().instance().set(&DemoKey::HeartbeatCount, &0u32);
        Ok(())
    }

    /// Writes a named persistent storage entry. Authorized only by the initialized admin.
    pub fn set_entry(
        env: Env,
        owner: Address,
        key: Symbol,
        value: String,
    ) -> Result<u32, DemoError> {
        let admin: Address = env
            .storage()
            .instance()
            .get(&DemoKey::Admin)
            .ok_or(DemoError::NotInitialized)?;

        owner.require_auth();
        if owner != admin {
            return Err(DemoError::Unauthorized);
        }

        env.storage()
            .persistent()
            .set(&DemoKey::Entry(key.clone()), &value);

        let count: u32 = env
            .storage()
            .instance()
            .get(&DemoKey::HeartbeatCount)
            .unwrap_or(0);
        let next_count = count.checked_add(1).ok_or(DemoError::MathOverflow)?;
        env.storage()
            .instance()
            .set(&DemoKey::HeartbeatCount, &next_count);

        EntryUpdated {
            key,
            value,
            heartbeat_count: next_count,
        }
        .publish(&env);

        Ok(next_count)
    }

    /// Reads a named persistent storage entry.
    pub fn get_entry(env: Env, key: Symbol) -> Option<String> {
        env.storage().persistent().get(&DemoKey::Entry(key))
    }

    /// Reads the contract's instance label.
    pub fn get_label(env: Env) -> Option<String> {
        env.storage().instance().get(&DemoKey::Label)
    }

    /// Reads the contract's heartbeat count.
    pub fn get_heartbeat_count(env: Env) -> u32 {
        env.storage()
            .instance()
            .get(&DemoKey::HeartbeatCount)
            .unwrap_or(0)
    }

    /// Self-extends this contract's instance + code TTL using Protocol 26 CAP-78.
    pub fn bump_self_instance(
        env: Env,
        extend_to: u32,
        min_extension: u32,
        max_extension: u32,
    ) -> Result<(), DemoError> {
        if min_extension == 0 || max_extension < min_extension || extend_to < max_extension {
            return Err(DemoError::InvalidExtensionWindow);
        }
        env.storage()
            .instance()
            .extend_ttl_with_limits(extend_to, min_extension, max_extension);
        Ok(())
    }

    /// Self-extends one of this contract's persistent `ContractData` entries using CAP-78.
    pub fn bump_self_persistent(
        env: Env,
        key: Symbol,
        extend_to: u32,
        min_extension: u32,
        max_extension: u32,
    ) -> Result<(), DemoError> {
        if min_extension == 0 || max_extension < min_extension || extend_to < max_extension {
            return Err(DemoError::InvalidExtensionWindow);
        }
        let storage_key = DemoKey::Entry(key);
        if !env.storage().persistent().has(&storage_key) {
            return Err(DemoError::EntryNotFound);
        }
        env.storage().persistent().extend_ttl_with_limits(
            &storage_key,
            extend_to,
            min_extension,
            max_extension,
        );
        Ok(())
    }
}

#[cfg(test)]
mod test;
