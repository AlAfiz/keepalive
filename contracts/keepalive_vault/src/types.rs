use soroban_sdk::{contracterror, contractevent, contracttype, Address};

/// Storage keys for `KeepAliveVault`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    /// Vault administrator (stored in instance storage).
    Admin,
    /// Native XLM Stellar Asset Contract address (stored in instance storage).
    XlmToken,
    /// Monotonically increasing count of created policies (stored in instance storage).
    PolicyCount,
    /// Individual renewal policy record (stored in persistent storage).
    Policy(u64),
}

/// On-chain renewal policy defining CAP-78 extension bounds, cooldown, and keeper bounty.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Policy {
    /// Unique 1-based policy identifier.
    pub id: u64,
    /// Owner authorized to pause, update, and withdraw remaining XLM budget.
    pub owner: Address,
    /// Target Soroban contract whose instance, Wasm code, and CAP-85 executable ref are extended.
    /// Note: Cross-contract CAP-78 extensions cannot extend arbitrary external persistent
    /// `ContractData` keys; those must be extended off-chain via `ExtendFootprintTTLOp`.
    pub target: Address,
    /// Target TTL horizon (ledgers from current ledger) passed to `extend_ttl_with_limits`.
    pub extend_to: u32,
    /// Minimum required extension delta (ledgers) for the host to perform a bump; otherwise no-op.
    pub min_extension: u32,
    /// Maximum extension delta (ledgers) allowed in a single renewal (CAP-78 safety clamp).
    pub max_extension: u32,
    /// Minimum ledgers required between consecutive renewals to prevent keeper budget drain.
    pub cooldown_ledgers: u32,
    /// Fixed XLM bounty (in stroops) paid to the keeper upon a valid renewal.
    pub bounty_per_renew: i128,
    /// Remaining pre-funded XLM balance (in stroops) reserved for this policy.
    pub budget_remaining: i128,
    /// Ledger sequence of the most recent renewal (valid when `has_renewed == true`).
    pub last_renew_ledger: u32,
    /// Explicit flag distinguishing the first-ever renewal from a renewal at ledger 0.
    pub has_renewed: bool,
    /// Total number of renewals executed under this policy.
    pub total_renewals: u32,
    /// When `true`, `renew()` is fail-closed with `Error::PolicyPaused`.
    pub paused: bool,
}

/// Explicit fail-closed error codes returned by `KeepAliveVault`.
///
/// Note: Authorization failures from `Address::require_auth()` trap at the Soroban host level
/// (`Error(Auth, InvalidAction)`) before contract logic executes.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    PolicyNotFound = 3,
    PolicyPaused = 4,
    CooldownActive = 5,
    InsufficientBudget = 6,
    InvalidExtensionWindow = 7,
    InvalidBounty = 8,
    InvalidCooldown = 9,
    InvalidAmount = 10,
    MathOverflow = 11,
    Unauthorized = 12,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultInitialized {
    #[topic]
    pub admin: Address,
    pub xlm_token: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PolicyCreated {
    #[topic]
    pub policy_id: u64,
    #[topic]
    pub owner: Address,
    #[topic]
    pub target: Address,
    pub extend_to: u32,
    pub min_extension: u32,
    pub max_extension: u32,
    pub cooldown_ledgers: u32,
    pub bounty_per_renew: i128,
    pub budget_remaining: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PolicyFunded {
    #[topic]
    pub policy_id: u64,
    #[topic]
    pub from: Address,
    pub amount: i128,
    pub budget_remaining: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PolicyRenewed {
    #[topic]
    pub policy_id: u64,
    #[topic]
    pub target: Address,
    #[topic]
    pub keeper: Address,
    pub bounty_paid: i128,
    pub budget_remaining: i128,
    pub ledger: u32,
    pub total_renewals: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PolicyPauseChanged {
    #[topic]
    pub policy_id: u64,
    #[topic]
    pub owner: Address,
    pub paused: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PolicyUpdated {
    #[topic]
    pub policy_id: u64,
    #[topic]
    pub owner: Address,
    pub extend_to: u32,
    pub min_extension: u32,
    pub max_extension: u32,
    pub cooldown_ledgers: u32,
    pub bounty_per_renew: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PolicyWithdrawn {
    #[topic]
    pub policy_id: u64,
    #[topic]
    pub owner: Address,
    pub amount: i128,
    pub budget_remaining: i128,
}
