# KeepAlive (`TTLGuard`) — Stellar Protocol 30 ("Bell")

> On Stellar Soroban, smart contract data quietly expires and gets archived unless someone pays rent — like a domain name expiring and knocking your app offline. **`KeepAlive`** scans real mainnet contracts for expiring state, lets teams pre-fund a safe XLM renewal vault, and pays permissionless keepers a capped bounty to extend TTLs automatically.

Built for **Stellar Hacks: Full Orbit** on **Stellar Protocol 30 ("Bell")** (`soroban-sdk 30.x`, `stellar-cli 30.0.1`, `@stellar/stellar-sdk 17.4.0`, `Node >= 22.12`).

---

## 1. Environment Honesty & Protocol Boundaries

| Layer | Environment | Execution Mode | What Is Verified |
| --- | --- | --- | --- |
| **Mainnet Health Audit** (`packages/scanner` + Web Tab 1) | **Mainnet (`PUBLIC`)** | **Read-Only Telemetry** | Live `getLatestLedger`, `getLedgerEntries` (instance, Wasm code, CAP-85 external ref), and `simulateTransaction` `ExtendFootprintTTLOp` rent quotes across 11 verified Mainnet contracts ([evidence/mainnet-scan.json](./evidence/mainnet-scan.json)). |
| **Keeper Vault & Demo Target** (`contracts/*` + Web Tab 2 + `packages/keeper`) | **Testnet (`TESTNET`)** | **Live On-Chain Execution** | Deployed `KeepAliveVault` & `DemoTarget`, funded native XLM SAC policy, live keeper `renew()` tx, live `ExtendFootprintTTLOp` simulation/submission via Stellar Wallets Kit (Varial / Albedo / xBull). |
| **Adversarial Judge Mode** (`contracts/keepalive_vault/src/test.rs` + Web Tab 3) | **Unit Tests + Testnet RPC** | **Unit Proofs + Live Simulation** | 12/12 Rust unit tests passing (including all 7 fail-closed / CAP-78 clamp checks) + live `rpc.simulateTransaction` attack probes against the deployed Testnet vault. |

### Honest Soroban Protocol 26 / 28 / 30 Boundaries
1. **Cross-contract CAP-78 scope:** `env.deployer().extend_ttl_with_limits(target, extend_to, min_extension, max_extension)` extends another contract's **instance**, **Wasm code**, and **Protocol 28 CAP-85 external executable reference** entries. Soroban does **not** allow cross-contract calls to extend another contract's arbitrary persistent `ContractData` keys — those are explicitly supported off-chain via `ExtendFootprintTTLOp` (and `RestoreFootprintOp` for archived entries) in both `keepalive extend-keys` and Dashboard Tab 2.
2. **`get_ttl()` is `testutils`-only:** Production Wasm cannot inspect another contract's `liveUntilLedger`. `KeepAliveVault` enforces fail-closed safety on-chain using **CAP-78 bounded extension** (`min_extension`, `max_extension`, `extend_to`) + **`cooldown_ledgers`** + **fixed `bounty_per_renew`** + **pre-funded `budget_remaining`**, while self-extending its own instance and policy entries via CAP-78.
3. **Standard RPC only:** Uses only universally supported Soroban RPC methods (`getLatestLedger`, `getLedgerEntries`, `simulateTransaction`, `sendTransaction`, `getTransaction`) with configurable endpoints via `.env`.

---

## 2. Architecture

```mermaid
flowchart LR
  subgraph Mainnet["Mainnet (Read-Only Telemetry)"]
    MRPC["Stellar Mainnet RPC"]
    WList["Verified Watchlist (11 Contracts)"]
    WList --> Scanner["@keepalive/scanner (CAP-85 + Rent Sim)"]
    MRPC --> Scanner
    Scanner --> Evidence["evidence/mainnet-scan.json (SHA-256)"]
  end

  subgraph Testnet["Testnet (Live On-Chain Execution)"]
    Owner["Policy Owner (Varial / CLI)"] -->|"create_policy / fund_policy / pause / withdraw"| Vault["KeepAliveVault (CAP-78 + XLM SAC)"]
    Keeper["Permissionless Keeper (CLI / Web)"] -->|"renew(policy_id, keeper)"| Vault
    Vault -->|"deployer.extend_ttl_with_limits"| Target["DemoTarget (Instance + Code; scanner supports CAP-85 Refs)"]
    Vault -->|"XLM SAC bounty transfer"| Keeper
    Keeper -->|"ExtendFootprintTTLOp / RestoreFootprintOp"| Persist["DemoTarget Persistent ContractData Keys"]
  end

  Evidence --> Web["apps/web Dashboard (3 Tabs)"]
  Vault --> Web
```

---

## 3. Verified Live Testnet Deployments & Transaction Proofs

All addresses and transaction hashes below are recorded in [evidence/testnet-deployment.json](./evidence/testnet-deployment.json):

| Network | Contract | Contract ID | Wasm Hash (SHA-256) | Explorer |
| --- | --- | --- | --- | --- |
| Testnet | `KeepAliveVault` | `CABCIQT3GHYPGOAACF3XPKUIXBYKEBWZ47Z5RB57CFCRKBUSHC55SA3I` | `e9427f3b76755dd25a6ec238e58a27a5103ccaeef5cebfede3b080a597fdeabe` | [Stellar Expert](https://stellar.expert/explorer/testnet/contract/CABCIQT3GHYPGOAACF3XPKUIXBYKEBWZ47Z5RB57CFCRKBUSHC55SA3I) |
| Testnet | `DemoTarget` | `CBIGVESTFAZ273AGFHAHIZND3SSOE3KJIMMJVHGS6BFQRONVBQ55EONL` | `8da09534fff72e4635b39435d5f7c8b60f6765d9a6eddc7260782e79cd72a72b` | [Stellar Expert](https://stellar.expert/explorer/testnet/contract/CBIGVESTFAZ273AGFHAHIZND3SSOE3KJIMMJVHGS6BFQRONVBQ55EONL) |
| Testnet | Native XLM SAC | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` | Built-in SAC | [Stellar Expert](https://stellar.expert/explorer/testnet/contract/CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC) |

### Verified Testnet Transaction Log

| Action | Tx Hash | Details | Explorer |
| --- | --- | --- | --- |
| `KeepAliveVault::initialize` | `20221242cc5b86bfd3e10401ab105b6842e1b2869881c7306f270b3ef345185f` | Configured admin & Testnet Native XLM SAC | [View TX](https://stellar.expert/explorer/testnet/tx/20221242cc5b86bfd3e10401ab105b6842e1b2869881c7306f270b3ef345185f) |
| `DemoTarget::initialize` | `1af7b7bc73eccd334a1fc03e287ee3e23655804c4f716d1e9ec1d02b43558e2f` | Initialized `"KeepAlive Live Demo Target"` | [View TX](https://stellar.expert/explorer/testnet/tx/1af7b7bc73eccd334a1fc03e287ee3e23655804c4f716d1e9ec1d02b43558e2f) |
| `DemoTarget::set_entry` | `f1a41cf548486c29fe4256980d318d3cc8b2bc53936c5813c7e152c6c2cb8f75` | Wrote persistent `price_feed = "XLM/USD=0.25"` | [View TX](https://stellar.expert/explorer/testnet/tx/f1a41cf548486c29fe4256980d318d3cc8b2bc53936c5813c7e152c6c2cb8f75) |
| `KeepAliveVault::create_policy` | `e4ede21213a01bc0955a7a7fe98a7d9e1eb25b03d8619007108f874b9484c2c4` | Policy #1: 10 XLM deposit, 1 XLM bounty, CAP-78 `extend_to=2500000`, `min=1000`, `max=50000`, `cooldown=20` | [View TX](https://stellar.expert/explorer/testnet/tx/e4ede21213a01bc0955a7a7fe98a7d9e1eb25b03d8619007108f874b9484c2c4) |
| `KeepAliveVault::renew` (#1) | `92d8bbb6c6b4abe09248b28fe3586025b2bdf336ecd475718e534f2b198138bb` | Executed by keeper `GCZ2TN...2KY` at ledger `6456415`; paid `1 XLM` bounty (`9 XLM` remaining); `DemoTarget` post-renew `liveUntilLedger: 6627252` @ ledger `6456421` | [View TX](https://stellar.expert/explorer/testnet/tx/92d8bbb6c6b4abe09248b28fe3586025b2bdf336ecd475718e534f2b198138bb) |
| `KeepAliveVault::renew` (#2 — Exact Pre/Post Delta) | `90c1f4d7ab5bb5e90893d81fa36f825f0b9c806debcd861ecd8de577a3f66ee3` | Executed at ledger `6471774`; paid `1 XLM` bounty (`8 XLM` remaining); **`DemoTarget` `liveUntilLedger`: `6,627,252` → `6,677,252` (`+50,000` ledgers exact CAP-78 `max_extension` clamp!)** | [View TX](https://stellar.expert/explorer/testnet/tx/90c1f4d7ab5bb5e90893d81fa36f825f0b9c806debcd861ecd8de577a3f66ee3) |
| `ExtendFootprintTTLOp` (`DemoTarget::price_feed`) | `11c557c38cb6efc0b980a944d7f2bc5c3380249e991e06bf2a0240e984f28d7e` | Off-chain persistent key TTL extension (`+518,400` ledgers) → new `liveUntilLedger: 6,990,182` | [View TX](https://stellar.expert/explorer/testnet/tx/11c557c38cb6efc0b980a944d7f2bc5c3380249e991e06bf2a0240e984f28d7e) |
| `KeepAliveVault::pause` (Policy #2 — Judge Mode Case 2) | `b719a15dfc3654387d7ccc7d44c98c138a4984e5bd11bc945ba2271705146301` | Paused Policy #2 (created in tx `4a382f...cded`) so live Judge Mode `renew(#2)` proves `Error(Contract, #4) PolicyPaused` | [View TX](https://stellar.expert/explorer/testnet/tx/b719a15dfc3654387d7ccc7d44c98c138a4984e5bd11bc945ba2271705146301) |
| `KeepAliveVault::create_policy` (Policy #3 — Judge Mode Case 3) | `c2a82115d176e94afa6c58028189a2689cf62c6411b8d493a0d282fc250c4348` | Created 0-XLM-budget Policy #3 (`bounty = 1 XLM`) so live Judge Mode `renew(#3)` proves `Error(Contract, #6) InsufficientBudget` | [View TX](https://stellar.expert/explorer/testnet/tx/c2a82115d176e94afa6c58028189a2689cf62c6411b8d493a0d282fc250c4348) |

- **Stellar Registry Verification Status:** *Skipped (optional)* — deterministic optimized Wasm hashes are recorded above and in `evidence/testnet-deployment.json`.

---

## 4. Live Mainnet Health Audit Snapshot (`evidence/mainnet-scan.json`)

Captured live on **Stellar Mainnet** at ledger **`#66,203,034`** (`2026-12-26T17:37:29Z`, SHA-256 `0f0609088d61282970c98b328ef4923f52f95e421aef34436ff25f27daff7de1`):
- **11 verified Mainnet contracts scanned** (0 archived, 9 healthy, **1 WARNING**, **1 CRITICAL**):
  - **CRITICAL (`6.5d` remaining):** `KALE Token (SAC)` (`CB23WR...OUOV`, `liveUntilLedger #66,315,879`) — live simulated rent to extend `+30d` is only `0.0184 XLM` (`Max ~180d` is `0.1315 XLM`).
  - **WARNING (`28.5d` remaining):** `Blend v2 Backstop` (`CAQQR5...3IM7`, `liveUntilLedger #66,694,951`) — live simulated rent `+30d = 0.0301 XLM`, `+90d = 24.1392 XLM`.
  - Full reproducible JSON evidence bundle: [evidence/mainnet-scan.json](./evidence/mainnet-scan.json).

---

## 5. Adversarial "Judge Mode" — 7 Proven Fail-Closed Checks

| # | Adversarial Check | Expected Fail-Closed Outcome | Rust Unit Test (`contracts/keepalive_vault/src/test.rs`) | Dashboard Tab 3 |
| --- | --- | --- | --- | --- |
| 1 | Renew during active cooldown | `Error::CooldownActive (#5)` | `judge_1_renew_during_cooldown_fails_closed` | Live Testnet Simulation |
| 2 | Renew while policy is paused | `Error::PolicyPaused (#4)` | `judge_2_renew_while_paused_fails_closed` | Live Testnet Simulation |
| 3 | Renew with `budget < bounty` | `Error::InsufficientBudget (#6)` | `judge_3_renew_insufficient_budget_fails_closed` | Live Testnet Simulation |
| 4 | Non-owner `withdraw`/`pause`/`update_policy` | Host `Error(Auth, InvalidAction)` | `judge_4_non_owner_admin_actions_rejected` | Live Testnet Simulation |
| 5 | Invalid CAP-78 window (`min==0`, `max<min`, `extend_to<max`) | `Error::InvalidExtensionWindow (#7)` | `judge_5_invalid_extension_window_fails_closed` | Live Testnet Simulation |
| 6 | Zero or negative `bounty_per_renew` | `Error::InvalidBounty (#8)` | `judge_6_zero_or_negative_bounty_fails_closed` | Live Testnet Simulation |
| 7 | CAP-78 `max_extension` clamp proof | Target TTL bump `== max_extension` (`< extend_to`) | `judge_7_cap78_max_extension_strictly_clamps_ttl_bump` | Live Policy #1 Bound Check |

---

## 6. One-Command Quickstart

```bash
# 1. Run all Rust smart contract tests (12/12) + clippy + Protocol 30 Wasm builds
cargo test --workspace && cargo clippy --workspace --all-targets -- -D warnings && stellar contract build

# 2. Install & build all TypeScript packages (scanner, CLI keeper, web dashboard)
npm install && npm run build && npm test

# 3. Run a live Mainnet read-only state-archival scan & export SHA-256 JSON evidence
npm run keeper -- scan --network mainnet --rent --out evidence/mainnet-scan.json

# 4. Render Markdown audit table from any evidence bundle
npm run keeper -- report --input evidence/mainnet-scan.json

# 5. Dry-run the permissionless keeper bot against Testnet KeepAliveVault
npm run keeper -- watch --network testnet --vault CABCIQT3GHYPGOAACF3XPKUIXBYKEBWZ47Z5RB57CFCRKBUSHC55SA3I --dry-run --once

# 6. Simulate off-chain ExtendFootprintTTLOp for DemoTarget persistent key `price_feed`
npm run keeper -- extend-keys --network testnet --contract CBIGVESTFAZ273AGFHAHIZND3SSOE3KJIMMJVHGS6BFQRONVBQ55EONL --keys packages/keeper/demo-keys.json --extend-to 518400

# 7. Launch the developer dashboard locally
npm run dev:web
```

---

## 7. Demo Video Script (90–120 Seconds)

1. **[0:00–0:20] Problem & Hook (Tab 1 — Mainnet Health Audit):**
   - Open the dashboard directly on **Tab 1 (`MAINNET · READ-ONLY`)**.
   - Explain: *"On Stellar Soroban, smart contract state silently expires and archives unless rent is paid — like a domain expiring and taking your dApp offline. KeepAlive scans real Mainnet contracts live."*
   - Point directly to **KALE Token SAC (`6.5d` CRITICAL, `0.0184 XLM` to extend +30d)** and **Blend v2 Backstop (`28.5d` WARNING)**, click **Re-scan Live RPC**, and click **Download JSON Audit Bundle**.
2. **[0:20–1:05] Live Testnet Renewal Vault (Tab 2 — Testnet Keeper Vault):**
   - Switch to **Tab 2 (`TESTNET · LIVE ON-CHAIN`)** and connect **Varial** via Stellar Wallets Kit.
   - Show live `KeepAliveVault` XLM balance, `DemoTarget` instance/code TTL, and Policy #1 (`CAP-78 max_extension=50,000`, `1 XLM` keeper bounty).
   - Click **Run Keeper Renewal**, sign in Varial, and highlight the **Before → After `liveUntilLedger` delta (+50,000 ledgers)**, keeper bounty received, and clickable Stellar Expert tx link.
   - Scroll to the **External Persistent Keys (`ExtendFootprintTTLOp`)** panel and click **Simulate Rent** to show honest handling of Soroban's cross-contract persistent key boundary.
3. **[1:05–1:35] Adversarial Judge Mode (Tab 3 — Fail-Closed Proofs):**
   - Switch to **Tab 3 (`FAIL-CLOSED PROOFS`)** and click **Simulate All 7 Live**.
   - Show live Testnet RPC rejecting invalid CAP-78 windows (`#7`), zero bounties (`#8`), unauthorized admin calls, and confirming Policy #1's CAP-78 clamp bounds alongside the 12/12 Rust unit tests.
4. **[1:35–1:55] CLI Keeper & Closing:**
   - Show a 5-second terminal glimpse of `npm run keeper -- watch --network testnet --dry-run --once` and `cargo test --workspace` (12/12 green). Wrap up!
