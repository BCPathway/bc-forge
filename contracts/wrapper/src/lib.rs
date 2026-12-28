// SPDX-License-Identifier: MIT
//! # bc-forge Wrapper Contract
//!
//! Wraps any SEP-41 compliant token into a bc-forge compatible token,
//! enabling cross-contract interoperability. The wrapper itself implements
//! SEP-41 TokenInterface so it can be used anywhere a standard token is expected.
//!
//! ## Decimal Mismatch Handling
//! If the underlying token has a different decimal precision than the wrapper,
//! amounts are scaled accordingly on wrap/unwrap.
//!
//! ## Reentrancy Guard
//! A simple in-storage lock prevents reentrant calls to wrap, unwrap, and
//! withdraw.

#![no_std]

mod events;
pub mod math;

#[cfg(test)]
mod test;

use bc_forge_admin as admin;
use bc_forge_ttl as ttl;
use soroban_sdk::token::TokenInterface;
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, token::TokenClient, Address, Env, String,
};

// ─── Storage Structs ─────────────────────────────────────────────────────────

/// Vault state storing core yield-bearing vault parameters, deposit limits,
/// exchange rate, and fee accumulation metrics.
///
/// @title VaultState
#[derive(Clone, Debug, Eq, PartialEq)]
#[contracttype]
pub struct VaultState {
    /// Protocol/management fee rate represented in basis points (e.g. 100 = 1%, max 10000 = 100%).
    pub fee_rate_bps: u32,
    /// Address designated to receive collected vault fees.
    pub fee_receiver: Address,
    /// Minimum deposit limit per operation.
    pub min_deposit: i128,
    /// Maximum deposit cap per operation or total vault capacity.
    pub max_deposit: i128,
    /// Current exchange rate between wrapper shares and underlying asset.
    pub exchange_rate: i128,
    /// Accumulated undistributed/collected fees pending harvest or distribution.
    pub accumulated_fees: i128,
    /// Timestamp (ledger time) of the last fee accumulation or exchange rate update.
    pub last_update_timestamp: u64,
}

/// Cooldown and emergency cap configuration parameters.
#[derive(Clone, Debug, Eq, PartialEq)]
#[contracttype]
pub struct CooldownConfig {
    /// Whether withdrawal cooldown mode is active.
    pub enabled: bool,
    /// Delay (in ledgers) before a queued withdrawal can be claimed.
    pub cooldown_ledgers: u32,
    /// Maximum underlying tokens a user can withdraw/queue in the emergency window (0 = disabled).
    pub emergency_cap: i128,
    /// Emergency window duration (in ledgers).
    pub emergency_window_ledgers: u32,
}

/// Queued withdrawal request stored when cooldown mode is active.
#[derive(Clone, Debug, Eq, PartialEq)]
#[contracttype]
pub struct QueuedWithdrawal {
    /// Amount of shares burned for this withdrawal.
    pub shares: i128,
    /// Underlying token payout amount.
    pub amount: i128,
    /// Ledger sequence at or after which the queued amount can be claimed.
    pub release_ledger: u32,
}

/// Emergency window state for per-user cap tracking.
#[derive(Clone, Debug, Eq, PartialEq)]
#[contracttype]
pub struct UserEmergencyState {
    /// Total underlying tokens withdrawn/queued by user in the current window.
    pub amount_withdrawn: i128,
    /// Ledger sequence when the user's current emergency window started.
    pub window_start_ledger: u32,
}

/// Instance storage footprint and TTL diagnostics.
#[derive(Clone, Debug, Eq, PartialEq)]
#[contracttype]
pub struct StorageInfo {
    pub instance_ttl: u32,
    pub instance_keys: u32,
}

// ─── Storage Keys ────────────────────────────────────────────────────────────

#[derive(Clone)]
#[contracttype]
pub enum DataKey {
    /// Legacy admin slot — kept for ABI/storage compatibility. The contract
    /// now reads/writes the admin via `bc_forge_admin::has_admin` /
    /// `bc_forge_admin::get_admin`, so this variant is intentionally unused.
    #[allow(dead_code)]
    Admin,
    /// The underlying SEP-41 token contract address being wrapped.
    UnderlyingToken,
    /// Decimal places for the wrapper token.
    Decimals,
    /// Human-readable name of the wrapper token.
    Symbol,
    /// Human-readable symbol of the wrapper token.
    Name,
    /// Total vault share supply in circulation. Stored in instance storage
    /// and updated on every mint (`wrap`) and burn (`unwrap`, `burn`, `burn_from`).
    Supply,
    /// Cumulative underlying tokens received via `distribute_rewards` that have
    /// not yet been compounded. Stored in instance storage and incremented on
    /// every `distribute_rewards` call; nothing in this contract consumes or
    /// resets it yet — that is a later step in the Yield-Bearing Fee Vaults epic.
    PendingRewards,
    /// Per-account wrapped balance.
    Balance(Address),
    /// Per-account allowance: (owner, spender) → amount.
    Allowance(Address, Address),
    /// Allowance expiration ledger: (owner, spender) → exp_ledger.
    AllowanceExp(Address, Address),
    /// Reentrancy lock flag.
    Lock,
    /// Vault state parameters (fee rate, limits, exchange rate, fee accumulation).
    VaultState,
    /// Per-user deposit unlock timestamp (seconds since epoch): while the
    /// current ledger timestamp is before this value the user's deposit is
    /// time-locked and withdrawals revert via the `require_unlocked` guard.
    UnlockTime(Address),
    /// Cooldown and emergency cap configuration.
    CooldownConfig,
    /// Queued withdrawal for a user.
    QueuedWithdrawal(Address),
    /// Emergency cap tracking state for a user.
    UserEmergencyState(Address),
    /// Recorded live-until ledger for instance TTL diagnostics.
    InstanceLiveUntil,
}

// ─── Errors ──────────────────────────────────────────────────────────────────

/// Errors returned by the wrapper contract.
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[contracterror]
#[repr(u32)]
pub enum WrapperError {
    /// The contract has already been initialized.
    AlreadyInitialized = 1,
    /// The contract has not been initialized.
    NotInitialized = 2,
    /// The amount is invalid or cannot be represented after conversion.
    InvalidAmount = 3,
    /// Insufficient balance to perform the operation.
    InsufficientBalance = 4,
    /// Insufficient allowance to perform the operation.
    InsufficientAllowance = 5,
    /// The contract is currently paused.
    ContractPaused = 6,
    /// Reentrant call detected.
    Reentrant = 7,
    /// Cross-contract call to the underlying token failed.
    UnderlyingCallFailed = 8,
    /// The contract is already paused.
    AlreadyPaused = 9,
    /// The contract is not paused and cannot be unpaused.
    NotPaused = 10,
    /// The user's deposit is still time-locked; withdrawals revert until the
    /// unlock timestamp is reached.
    TokensLocked = 11,
    /// Share price cannot be computed: there are no outstanding vault shares.
    ZeroShares = 12,
    /// Vault state has not been configured.
    VaultStateNotSet = 13,
    /// Provided vault state parameters are invalid.
    InvalidVaultState = 14,
    /// Withdrawal queued: waiting for cooldown release ledger before payout.
    CooldownNotMet = 15,
    /// Emergency cap for user in current window has been exceeded.
    EmergencyCapExceeded = 16,
    /// No queued withdrawal found to claim, or already claimed.
    NoQueuedWithdrawal = 17,
    /// `rescue_tokens` was called on the underlying asset that `total_assets`
    /// accounts for. User funds can never leave through the rescue hatch.
    UnderlyingAssetProtected = 18,
    /// `rescue_tokens` was called with a non-positive amount.
    InvalidRescueAmount = 19,
    /// The minimum output bound passed to `deposit_with_slippage` or
    /// `withdraw_with_slippage` was not met at execution time.
    SlippageExceeded = 20,
    /// `rescue_tokens` was called on this vault's own share token. Share
    /// balances the vault holds are not stranded foreign assets.
    ///
    /// NOTE: this variant previously used code `20`; it was moved to `21` so
    /// that `SlippageExceeded` could occupy the code reserved by issue #1468.
    ShareTokenProtected = 21,
}

// ─── Contract ────────────────────────────────────────────────────────────────

#[contract]
pub struct WrapperContract;

impl WrapperContract {
    // ── Guards ───────────────────────────────────────────────────────────────

    fn read_recorded_live_until(env: &Env) -> u32 {
        env.storage()
            .instance()
            .get(&DataKey::InstanceLiveUntil)
            .unwrap_or(0)
    }

    fn remember_instance_extension(env: &Env, threshold: u32, extend_to: u32) {
        let current = env.ledger().sequence();
        let stored = Self::read_recorded_live_until(env);
        let remaining = stored.saturating_sub(current);
        if stored == 0 || remaining <= threshold {
            let requested = current.saturating_add(extend_to);
            if requested > stored {
                env.storage()
                    .instance()
                    .set(&DataKey::InstanceLiveUntil, &requested);
            }
        }
    }

    fn extend_instance_ttl(env: &Env) {
        ttl::extend_instance_ttl(env);
        Self::remember_instance_extension(
            env,
            ttl::INSTANCE_LIFETIME_THRESHOLD,
            ttl::INSTANCE_BUMP_AMOUNT,
        );
    }

    fn extend_instance_ttl_for_call(env: &Env) {
        Self::extend_instance_ttl(env);
    }

    fn get_instance_ttl_value(env: &Env) -> u32 {
        Self::read_recorded_live_until(env).saturating_sub(env.ledger().sequence())
    }

    fn get_storage_key_counts_value(env: &Env) -> u32 {
        let keys = [
            DataKey::UnderlyingToken,
            DataKey::Decimals,
            DataKey::Symbol,
            DataKey::Name,
            DataKey::Supply,
            DataKey::PendingRewards,
            DataKey::CooldownConfig,
        ];
        let mut count = 0u32;
        let mut i = 0;
        while i < keys.len() {
            if env.storage().instance().has(&keys[i]) {
                count += 1;
            }
            i += 1;
        }
        count
    }

    fn ensure_initialized(env: &Env) -> Result<(), WrapperError> {
        if admin::has_admin(env) {
            Ok(())
        } else {
            Err(WrapperError::NotInitialized)
        }
    }

    fn ensure_not_paused(env: &Env) -> Result<(), WrapperError> {
        if bc_forge_lifecycle::is_paused(env) {
            Err(WrapperError::ContractPaused)
        } else {
            Ok(())
        }
    }

    fn panic_on_err<T>(env: &Env, result: Result<T, WrapperError>) -> T {
        match result {
            Ok(v) => v,
            Err(e) => soroban_sdk::panic_with_error!(env, e),
        }
    }

    /// #730 – Guard: enforces the deposit time lockup.
    ///
    /// Checks the current ledger timestamp against the user's recorded unlock
    /// time and reverts with [`WrapperError::TokensLocked`] while the deposit
    /// is still locked. Passes when no lockup is recorded or once the unlock
    /// timestamp has been reached (inclusive boundary).
    fn require_unlocked(env: &Env, user: &Address) -> Result<(), WrapperError> {
        match Self::read_unlock_time(env, user) {
            Some(unlock_timestamp) if env.ledger().timestamp() < unlock_timestamp => {
                Err(WrapperError::TokensLocked)
            }
            _ => Ok(()),
        }
    }

    // ── Reentrancy Guard ─────────────────────────────────────────────────────

    fn acquire_lock(env: &Env) -> Result<(), WrapperError> {
        if env
            .storage()
            .instance()
            .get::<_, bool>(&DataKey::Lock)
            .unwrap_or(false)
        {
            return Err(WrapperError::Reentrant);
        }
        env.storage().instance().set(&DataKey::Lock, &true);
        Ok(())
    }

    fn release_lock(env: &Env) {
        env.storage().instance().set(&DataKey::Lock, &false);
    }

    // ── Storage Helpers ──────────────────────────────────────────────────────

    fn read_admin(env: &Env) -> Result<Address, WrapperError> {
        if admin::has_admin(env) {
            Ok(admin::get_admin(env))
        } else {
            Err(WrapperError::NotInitialized)
        }
    }

    fn read_underlying(env: &Env) -> Address {
        env.storage()
            .instance()
            .get(&DataKey::UnderlyingToken)
            .expect("underlying token not set")
    }

    fn read_vault_state(env: &Env) -> Result<VaultState, WrapperError> {
        env.storage()
            .instance()
            .get(&DataKey::VaultState)
            .ok_or(WrapperError::VaultStateNotSet)
    }

    fn write_vault_state(env: &Env, state: &VaultState) {
        env.storage().instance().set(&DataKey::VaultState, state);
    }

    fn read_balance(env: &Env, id: &Address) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::Balance(id.clone()))
            .unwrap_or(0)
    }

    fn write_balance(env: &Env, id: &Address, balance: i128) {
        let key = DataKey::Balance(id.clone());
        env.storage().persistent().set(&key, &balance);
        bc_forge_ttl::extend_storage_ttl_for_key(env, &key, bc_forge_ttl::BALANCE_LIFETIME_THRESHOLD, bc_forge_ttl::BALANCE_BUMP_AMOUNT);
    }

    fn read_unlock_time(env: &Env, user: &Address) -> Option<u64> {
        env.storage()
            .persistent()
            .get(&DataKey::UnlockTime(user.clone()))
    }

    fn write_unlock_time(env: &Env, user: &Address, unlock_timestamp: u64) {
        let key = DataKey::UnlockTime(user.clone());
        env.storage().persistent().set(&key, &unlock_timestamp);
        bc_forge_ttl::extend_storage_ttl_for_key(env, &key, bc_forge_ttl::BALANCE_LIFETIME_THRESHOLD, bc_forge_ttl::BALANCE_BUMP_AMOUNT);
    }

    fn remove_unlock_time(env: &Env, user: &Address) {
        env.storage()
            .persistent()
            .remove(&DataKey::UnlockTime(user.clone()));
    }

    /// Reads the total underlying token assets currently held by the vault.
    ///
    /// @notice Queries the underlying SEP-41 token balance of this contract.
    fn read_total_assets(env: &Env) -> i128 {
        let underlying_id = Self::read_underlying(env);
        let underlying_client = TokenClient::new(env, &underlying_id);
        underlying_client.balance(&env.current_contract_address())
    }

    /// Reads the total vault share supply from instance storage.
    ///
    /// @notice Returns the total number of shares in circulation; defaults to 0
    ///         when the supply has never been written (e.g. before initialization).
    fn read_supply(env: &Env) -> i128 {
        env.storage().instance().get(&DataKey::Supply).unwrap_or(0)
    }

    /// Writes the total vault share supply to instance storage.
    ///
    /// @notice Persists the updated share supply. Called after every mint
    ///         (wrap) and burn (unwrap/burn/burn_from) so the recorded supply
    ///         always mirrors outstanding shares.
    fn write_supply(env: &Env, supply: i128) {
        env.storage().instance().set(&DataKey::Supply, &supply);
    }

    /// Reads the cumulative amount of undistributed (not-yet-compounded) rewards.
    ///
    /// @notice Defaults to 0 when never written (e.g. before the first
    ///         `distribute_rewards` call).
    fn read_pending_rewards(env: &Env) -> i128 {
        env.storage()
            .instance()
            .get(&DataKey::PendingRewards)
            .unwrap_or(0)
    }

    /// Writes the cumulative amount of undistributed (not-yet-compounded) rewards.
    fn write_pending_rewards(env: &Env, pending_rewards: i128) {
        env.storage()
            .instance()
            .set(&DataKey::PendingRewards, &pending_rewards);
    }

    fn read_allowance(env: &Env, from: &Address, spender: &Address) -> i128 {
        // Check expiration first
        if let Some(exp) = env
            .storage()
            .persistent()
            .get::<_, u32>(&DataKey::AllowanceExp(from.clone(), spender.clone()))
        {
            if exp > 0 && env.ledger().sequence() > exp {
                return 0;
            }
        }
        env.storage()
            .persistent()
            .get(&DataKey::Allowance(from.clone(), spender.clone()))
            .unwrap_or(0)
    }

    fn write_allowance(env: &Env, from: &Address, spender: &Address, amount: i128, exp: u32) {
        let key = DataKey::Allowance(from.clone(), spender.clone());
        env.storage().persistent().set(&key, &amount);
        bc_forge_ttl::extend_storage_ttl_for_key(env, &key, bc_forge_ttl::BALANCE_LIFETIME_THRESHOLD, bc_forge_ttl::BALANCE_BUMP_AMOUNT);
        let exp_key = DataKey::AllowanceExp(from.clone(), spender.clone());
        env.storage().persistent().set(&exp_key, &exp);
        bc_forge_ttl::extend_storage_ttl_for_key(env, &exp_key, bc_forge_ttl::BALANCE_LIFETIME_THRESHOLD, bc_forge_ttl::BALANCE_BUMP_AMOUNT);
    }

    fn move_balance(
        env: &Env,
        from: &Address,
        to: &Address,
        amount: i128,
    ) -> Result<(), WrapperError> {
        let from_balance = Self::read_balance(env, from);
        if from_balance < amount {
            return Err(WrapperError::InsufficientBalance);
        }
        if from != to {
            Self::write_balance(env, from, from_balance - amount);
            Self::write_balance(env, to, Self::read_balance(env, to) + amount);
        }
        Ok(())
    }

    // ── Decimal Scaling & Rounding Math ─────────────────────────────────────

    /// Returns the wrapper's own decimal precision.
    fn wrapper_decimals(env: &Env) -> u32 {
        env.storage()
            .instance()
            .get(&DataKey::Decimals)
            .unwrap_or(7)
    }

    /// Scales `amount` from underlying decimals to wrapper decimals, strictly rounding down.
    fn scale_to_wrapper(
        underlying_decimals: u32,
        wrapper_decimals: u32,
        amount: i128,
    ) -> Option<i128> {
        math::scale_decimals_down(amount, underlying_decimals, wrapper_decimals)
    }

    /// Scales `amount` from wrapper decimals back to underlying decimals, strictly rounding down.
    fn scale_to_underlying(
        underlying_decimals: u32,
        wrapper_decimals: u32,
        amount: i128,
    ) -> Option<i128> {
        math::scale_decimals_down(amount, wrapper_decimals, underlying_decimals)
    }

    /// Calculates shares for a given amount of underlying assets, strictly rounding down (floor)
    /// in favor of the protocol to mitigate rounding error inflation.
    fn calc_shares_for_assets(env: &Env, underlying_decimals: u32, assets: i128) -> Option<i128> {
        if assets <= 0 {
            return None;
        }
        let wrapper_decimals = Self::wrapper_decimals(env);
        let scaled_assets = Self::scale_to_wrapper(underlying_decimals, wrapper_decimals, assets)?;

        if let Ok(vault_state) = Self::read_vault_state(env) {
            if vault_state.exchange_rate > 0 {
                return math::mul_div_down(
                    scaled_assets,
                    math::SCALING_FACTOR,
                    vault_state.exchange_rate,
                );
            }
        }

        Some(scaled_assets)
    }

    /// Calculates underlying assets returned for a given amount of shares, strictly rounding down (floor)
    /// in favor of the protocol to mitigate reserve asset leakage.
    fn calc_assets_for_shares(env: &Env, underlying_decimals: u32, shares: i128) -> Option<i128> {
        if shares <= 0 {
            return None;
        }
        let wrapper_decimals = Self::wrapper_decimals(env);

        let scaled_shares = if let Ok(vault_state) = Self::read_vault_state(env) {
            if vault_state.exchange_rate > 0 {
                math::mul_div_down(shares, vault_state.exchange_rate, math::SCALING_FACTOR)?
            } else {
                shares
            }
        } else {
            shares
        };

        Self::scale_to_underlying(underlying_decimals, wrapper_decimals, scaled_shares)
    }

    fn read_cooldown_config(env: &Env) -> CooldownConfig {
        env.storage()
            .instance()
            .get(&DataKey::CooldownConfig)
            .unwrap_or(CooldownConfig {
                enabled: false,
                cooldown_ledgers: 0,
                emergency_cap: 0,
                emergency_window_ledgers: 0,
            })
    }

    fn write_cooldown_config(env: &Env, config: &CooldownConfig) {
        env.storage()
            .instance()
            .set(&DataKey::CooldownConfig, config);
    }

    fn read_queued_withdrawal(env: &Env, user: &Address) -> Option<QueuedWithdrawal> {
        env.storage()
            .persistent()
            .get(&DataKey::QueuedWithdrawal(user.clone()))
    }

    fn write_queued_withdrawal(env: &Env, user: &Address, queued: &QueuedWithdrawal) {
        let key = DataKey::QueuedWithdrawal(user.clone());
        env.storage().persistent().set(&key, queued);
        bc_forge_ttl::extend_storage_ttl_for_key(env, &key, bc_forge_ttl::BALANCE_LIFETIME_THRESHOLD, bc_forge_ttl::BALANCE_BUMP_AMOUNT);
    }

    fn remove_queued_withdrawal(env: &Env, user: &Address) {
        env.storage()
            .persistent()
            .remove(&DataKey::QueuedWithdrawal(user.clone()));
    }

    fn read_user_emergency_state(env: &Env, user: &Address) -> Option<UserEmergencyState> {
        env.storage()
            .persistent()
            .get(&DataKey::UserEmergencyState(user.clone()))
    }

    fn write_user_emergency_state(env: &Env, user: &Address, state: &UserEmergencyState) {
        let key = DataKey::UserEmergencyState(user.clone());
        env.storage().persistent().set(&key, state);
        bc_forge_ttl::extend_storage_ttl_for_key(env, &key, bc_forge_ttl::BALANCE_LIFETIME_THRESHOLD, bc_forge_ttl::BALANCE_BUMP_AMOUNT);
    }

    fn check_and_update_emergency_cap(
        env: &Env,
        user: &Address,
        requested_amount: i128,
        config: &CooldownConfig,
    ) -> Result<(), WrapperError> {
        if config.emergency_cap > 0 {
            let current_ledger = env.ledger().sequence();
            let mut state = match Self::read_user_emergency_state(env, user) {
                Some(mut s) => {
                    if config.emergency_window_ledgers > 0
                        && current_ledger
                            >= s.window_start_ledger
                                .saturating_add(config.emergency_window_ledgers)
                    {
                        s.amount_withdrawn = 0;
                        s.window_start_ledger = current_ledger;
                    }
                    s
                }
                None => UserEmergencyState {
                    amount_withdrawn: 0,
                    window_start_ledger: current_ledger,
                },
            };

            let new_withdrawn = state
                .amount_withdrawn
                .checked_add(requested_amount)
                .ok_or(WrapperError::InvalidAmount)?;

            if new_withdrawn > config.emergency_cap {
                return Err(WrapperError::EmergencyCapExceeded);
            }

            state.amount_withdrawn = new_withdrawn;
            Self::write_user_emergency_state(env, user, &state);
        }
        Ok(())
    }
}

// ─── Public Interface ─────────────────────────────────────────────────────────

#[contractimpl]
impl WrapperContract {
    /// Initialize the wrapper contract.
    ///
    /// # Arguments
    /// * `admin`             - Admin address with control over the wrapper.
    /// * `token_contract_id` - The SEP-41 token contract to wrap.
    /// * `decimal`           - Decimal precision for the wrapper token.
    /// * `name`              - Human-readable name (e.g. "Wrapped USDC").
    /// * `symbol`            - Ticker symbol (e.g. "wUSDC").
    pub fn initialize(
        env: Env,
        admin: Address,
        token_contract_id: Address,
        decimal: u32,
        name: String,
        symbol: String,
    ) -> Result<(), WrapperError> {
        // Ensure only the deployer can initialize the contract
        env.current_contract_address().require_auth();
        Self::extend_instance_ttl(&env);

        if admin::has_admin(&env) {
            return Err(WrapperError::AlreadyInitialized);
        }

        admin::set_admin(&env, &admin);
        env.storage()
            .instance()
            .set(&DataKey::UnderlyingToken, &token_contract_id);
        env.storage().instance().set(&DataKey::Decimals, &decimal);
        env.storage().instance().set(&DataKey::Name, &name);
        env.storage().instance().set(&DataKey::Symbol, &symbol);
        Self::write_supply(&env, 0);

        events::emit_initialized(&env, &admin, &token_contract_id);
        Ok(())
    }

    /// Returns storage diagnostics for the wrapper contract.
    pub fn get_storage_info(env: Env) -> StorageInfo {
        Self::extend_instance_ttl_for_call(&env);
        StorageInfo {
            instance_ttl: Self::get_instance_ttl_value(&env),
            instance_keys: Self::get_storage_key_counts_value(&env),
        }
    }

    /// Returns the recorded remaining instance TTL in ledgers.
    pub fn get_instance_ttl(env: Env) -> u32 {
        Self::extend_instance_ttl_for_call(&env);
        Self::get_instance_ttl_value(&env)
    }

    /// Returns the number of populated singleton instance keys.
    pub fn get_storage_key_counts(env: Env) -> u32 {
        Self::extend_instance_ttl_for_call(&env);
        Self::get_storage_key_counts_value(&env)
    }

    /// Wrap `amount` of the underlying token.
    ///
    /// Transfers `amount` of the underlying token from `caller` into this contract,
    /// then mints the equivalent wrapped tokens to `caller`, scaling for any decimal
    /// mismatch between the underlying and wrapper.
    ///
    /// # Security
    /// Protected by a reentrancy guard. The caller must have pre-approved this
    /// contract to spend `amount` of the underlying token.
    pub fn wrap(env: Env, caller: Address, amount: i128) -> Result<(), WrapperError> {
        Self::ensure_initialized(&env)?;
        Self::ensure_not_paused(&env)?;
        caller.require_auth();

        if amount <= 0 {
            return Err(WrapperError::InvalidAmount);
        }

        Self::acquire_lock(&env)?;

        let underlying_id = Self::read_underlying(&env);
        let underlying_client = TokenClient::new(&env, &underlying_id);

        // Pull underlying tokens from caller into this contract
        underlying_client.transfer_from(
            &env.current_contract_address(),
            &caller,
            &env.current_contract_address(),
            &amount,
        );

        // Scale amount to wrapper shares, rounding down
        let underlying_decimals = underlying_client.decimals();
        let wrapped_amount = Self::calc_shares_for_assets(&env, underlying_decimals, amount)
            .unwrap_or_else(|| soroban_sdk::panic_with_error!(&env, WrapperError::InvalidAmount));

        if wrapped_amount <= 0 {
            Self::release_lock(&env);
            return Err(WrapperError::InvalidAmount);
        }

        // Mint wrapped tokens to caller
        let new_balance = Self::read_balance(&env, &caller) + wrapped_amount;
        Self::write_balance(&env, &caller, new_balance);
        Self::write_supply(&env, Self::read_supply(&env) + wrapped_amount);

        Self::release_lock(&env);
        events::emit_wrap(&env, &caller, amount, wrapped_amount);
        Ok(())
    }

    /// Deposit `assets` of the underlying token and receive proportional vault shares.
    ///
    /// This is the vault-style entry point (analogous to ERC-4626 `deposit`). Unlike
    /// [`WrapperContract::wrap`], which mints shares at a flat decimal-scaled 1:1 rate,
    /// `deposit` always uses the **current share price**, including the virtual offset
    /// in [`math::VIRTUAL_OFFSET`], so that depositors entering after rewards have been
    /// distributed receive the correct (lower) number of shares:
    ///
    /// ```text
    /// shares_out = assets * (total_shares + OFFSET) / (total_assets + OFFSET)
    /// ```
    ///
    /// On an empty vault the offset cancels and the first deposit is still 1:1.
    /// A donation that lands in the vault before that deposit is part of
    /// `total_assets` and is absorbed by the virtual shares, so it cannot inflate
    /// the first depositor out of their assets.
    ///
    /// Rounding is in favour of the protocol (floor division), and the call reverts if the
    /// computed share amount rounds down to zero.
    ///
    /// # Arguments
    /// * `env`    - The Soroban environment.
    /// * `caller` - Address depositing underlying tokens; must have pre-approved this
    ///              contract to spend `assets` of the underlying token.
    /// * `assets` - Amount of underlying tokens to deposit. Must be positive.
    ///
    /// # Returns
    /// The number of vault shares minted to `caller`.
    ///
    /// # Errors
    /// * [`WrapperError::NotInitialized`] if the contract is uninitialized.
    /// * [`WrapperError::ContractPaused`] if operations are paused.
    /// * [`WrapperError::InvalidAmount`] if `assets` is non-positive, or if the share
    ///   calculation overflows or rounds down to zero.
    /// * [`WrapperError::Reentrant`] if a reentrant call is detected.
    ///
    /// # Security
    /// Protected by a reentrancy guard. The caller must have pre-approved this
    /// contract to spend `assets` of the underlying token.
    pub fn deposit(env: Env, caller: Address, assets: i128) -> Result<i128, WrapperError> {
        Self::ensure_initialized(&env)?;
        Self::ensure_not_paused(&env)?;
        caller.require_auth();

        if assets <= 0 {
            return Err(WrapperError::InvalidAmount);
        }

        Self::acquire_lock(&env)?;

        let underlying_id = Self::read_underlying(&env);
        let underlying_client = TokenClient::new(&env, &underlying_id);

        // Pull underlying tokens from caller into this contract.
        underlying_client.transfer_from(
            &env.current_contract_address(),
            &caller,
            &env.current_contract_address(),
            &assets,
        );

        // Mint shares against the pre-deposit totals. The transfer above is
        // already in the token balance, so subtract it back. Donations that
        // arrived without minting shares stay in `total_assets_before` and are
        // priced through the virtual offset:
        //   shares = assets * (total_shares + OFFSET) / (total_assets + OFFSET)
        // An empty vault (both totals zero) still mints 1:1 because OFFSET cancels.
        let total_shares = Self::read_supply(&env);
        let total_assets_after = underlying_client.balance(&env.current_contract_address());
        let total_assets_before = total_assets_after
            .checked_sub(assets)
            .unwrap_or_else(|| soroban_sdk::panic_with_error!(&env, WrapperError::InvalidAmount));
        if total_assets_before < 0 {
            Self::release_lock(&env);
            return Err(WrapperError::InvalidAmount);
        }

        let shares_out = math::convert_to_shares(assets, total_shares, total_assets_before)
            .unwrap_or_else(|| soroban_sdk::panic_with_error!(&env, WrapperError::InvalidAmount));

        if shares_out <= 0 {
            Self::release_lock(&env);
            return Err(WrapperError::InvalidAmount);
        }

        // Mint shares to caller.
        let new_balance = Self::read_balance(&env, &caller) + shares_out;
        Self::write_balance(&env, &caller, new_balance);
        Self::write_supply(&env, total_shares + shares_out);

        Self::release_lock(&env);
        events::emit_deposit(&env, &caller, assets, shares_out);
        Ok(shares_out)
    }

    /// Deposit underlying assets while enforcing a minimum number of shares out.
    ///
    /// This is a thin, slippage-aware wrapper around [`WrapperContract::deposit`].
    /// The underlying deposit is executed first; if the number of shares minted
    /// is below `min_shares_out` the call returns
    /// [`WrapperError::SlippageExceeded`]. Because the check happens inside the
    /// same contract invocation, returning the error reverts the whole deposit
    /// (including the token transfer and share mint) atomically.
    ///
    /// `deposit` itself is left unchanged, so existing callers remain backward
    /// compatible.
    ///
    /// # Arguments
    /// * `env`            - The Soroban environment.
    /// * `caller`         - Address depositing underlying tokens; must have
    ///                      pre-approved this contract to spend `assets`.
    /// * `assets`         - Amount of underlying tokens to deposit. Must be positive.
    /// * `min_shares_out` - Minimum acceptable share amount. A non-positive
    ///                      bound disables the slippage check.
    ///
    /// # Returns
    /// The number of vault shares minted to `caller`.
    ///
    /// # Errors
    /// Any error from [`WrapperContract::deposit`], or
    /// [`WrapperError::SlippageExceeded`] when `shares_minted < min_shares_out`.
    pub fn deposit_with_slippage(
        env: Env,
        caller: Address,
        assets: i128,
        min_shares_out: i128,
    ) -> Result<i128, WrapperError> {
        let shares_minted = Self::deposit(env.clone(), caller, assets)?;
        if shares_minted < min_shares_out {
            return Err(WrapperError::SlippageExceeded);
        }
        Ok(shares_minted)
    }

    /// Unwrap `wrapped_amount` of wrapped tokens back to the underlying token.
    ///
    /// Burns `wrapped_amount` of wrapped tokens from `caller` and transfers the
    /// equivalent underlying tokens back to `caller`, scaling and rounding down
    /// in favor of the protocol.
    ///
    /// # Security
    /// Protected by a reentrancy guard, and enforces the deposit time lockup so
    /// a locked deposit cannot be exited early via `unwrap` either.
    pub fn unwrap(env: Env, caller: Address, wrapped_amount: i128) -> Result<(), WrapperError> {
        Self::ensure_initialized(&env)?;
        Self::ensure_not_paused(&env)?;
        caller.require_auth();

        if wrapped_amount <= 0 {
            return Err(WrapperError::InvalidAmount);
        }

        // #739 – enforce the deposit time lockup like `withdraw` does; without
        // this guard, `unwrap` would let a time-locked depositor exit early.
        Self::require_unlocked(&env, &caller)?;

        let balance = Self::read_balance(&env, &caller);
        if balance < wrapped_amount {
            return Err(WrapperError::InsufficientBalance);
        }

        Self::acquire_lock(&env)?;

        let underlying_id = Self::read_underlying(&env);
        let underlying_client = TokenClient::new(&env, &underlying_id);

        // Scale back to underlying tokens, rounding down
        let underlying_decimals = underlying_client.decimals();
        let underlying_amount =
            Self::calc_assets_for_shares(&env, underlying_decimals, wrapped_amount).unwrap_or_else(
                || soroban_sdk::panic_with_error!(&env, WrapperError::InvalidAmount),
            );

        if underlying_amount <= 0 {
            Self::release_lock(&env);
            return Err(WrapperError::InvalidAmount);
        }

        // Burn wrapped tokens
        Self::write_balance(&env, &caller, balance - wrapped_amount);
        Self::write_supply(&env, Self::read_supply(&env) - wrapped_amount);

        // Return underlying tokens to caller
        underlying_client.transfer(&env.current_contract_address(), &caller, &underlying_amount);

        Self::release_lock(&env);
        events::emit_unwrap(&env, &caller, wrapped_amount, underlying_amount);
        Ok(())
    }

    /// Rescues a foreign SEP-41 token balance out of the vault.
    ///
    /// SEP-41 tokens sent to the contract by mistake would otherwise be stuck:
    /// nothing in the wrapper's own interface moves a balance that does not
    /// belong to a shareholder who can sign. This escape hatch lets the admin
    /// send such a stranded balance to a recovery address.
    ///
    /// The ban covers two ids. The token stored at initialization as the
    /// underlying asset — the one whose contract balance [`WrapperContract::total_assets`]
    /// reports and whose movements back `unwrap`/`withdraw` — can never be
    /// rescued, and reverts with [`WrapperError::UnderlyingAssetProtected`].
    /// This vault's own share token is also rejected with
    /// [`WrapperError::ShareTokenProtected`], because shares sitting on the
    /// vault address are not a foreign balance. Every accounted user asset sits
    /// under the underlying id, so banning it bans the whole of `total_assets`.
    /// Any *other* token id is rescuable:
    /// the wrapper never accounts balances of a token it does not wrap, so no
    /// accounted funds can sit under a foreign id.
    ///
    /// # Security
    ///
    /// - Admin-gated: reverts unless `caller` holds the `Admin` role (or the
    ///   implicit all-roles grant the admin carries) via
    ///   [`admin::require_admin`].
    /// - `amount` must be positive.
    /// - Emits a `rescue` event on success.
    ///
    /// @notice Sends `amount` of the foreign SEP-41 token at `token` held by
    ///         this vault to `to`. Admin only; the underlying asset is
    ///         rejected and can never be rescued.
    /// @param caller The address requesting the rescue; must hold the Admin role.
    /// @param token The contract id of the stranded SEP-41 token to rescue.
    /// @param to The recovery address receiving the rescued balance.
    /// @param amount The amount of `token` to move to `to`; must be positive.
    /// @return `Ok(())` on success, [`WrapperError::UnderlyingAssetProtected`]
    ///         when `token` is the underlying asset, [`WrapperError::InvalidRescueAmount`]
    ///         when `amount <= 0`, or [`WrapperError::NotInitialized`] when the
    ///         contract is uninitialized.
    pub fn rescue_tokens(
        env: Env,
        caller: Address,
        token: Address,
        to: Address,
        amount: i128,
    ) -> Result<(), WrapperError> {
        Self::ensure_initialized(&env)?;
        admin::require_admin(&env, &caller);

        let underlying_id = Self::read_underlying(&env);
        if token == underlying_id {
            return Err(WrapperError::UnderlyingAssetProtected);
        }
        if token == env.current_contract_address() {
            return Err(WrapperError::ShareTokenProtected);
        }
        if amount <= 0 {
            return Err(WrapperError::InvalidRescueAmount);
        }

        let client = TokenClient::new(&env, &token);
        let contract_balance = client.balance(&env.current_contract_address());
        if contract_balance < amount {
            return Err(WrapperError::InsufficientBalance);
        }

        client.transfer(&env.current_contract_address(), &to, &amount);
        events::emit_rescued(&env, &caller, &token, &to, amount);
        Ok(())
    }

    /// Returns the address of the underlying SEP-41 token being wrapped.
    pub fn underlying_token(env: Env) -> Address {
        Self::panic_on_err(&env, Self::ensure_initialized(&env));
        Self::read_underlying(&env)
    }

    /// Returns the total vault share supply in circulation.
    ///
    /// @notice The tracked share supply is incremented on `wrap` (mint) and
    ///         decremented on `unwrap`, `burn`, and `burn_from`. Rewards
    ///         distributed via `distribute_rewards` do not change it.
    /// @param env The Soroban environment.
    /// @return The total number of outstanding vault shares.
    pub fn supply(env: Env) -> i128 {
        Self::panic_on_err(&env, Self::ensure_initialized(&env));
        Self::read_supply(&env)
    }

    /// Returns `user`'s vault share balance.
    ///
    /// @notice A vault share is minted 1:1 with the wrapper token on `wrap`
    ///         and burned 1:1 on `unwrap`/`withdraw`/`burn`/`burn_from`, so
    ///         this reads the same persistent `Balance` entry as the
    ///         `TokenInterface::balance` getter — exposed here under vault
    ///         vocabulary for callers reasoning about shares rather than
    ///         raw token units. Returns 0 for an address that has never held
    ///         shares.
    /// @param env The Soroban environment.
    /// @param user The address to query.
    /// @return The number of vault shares `user` currently holds.
    pub fn share_balance(env: Env, user: Address) -> i128 {
        Self::panic_on_err(&env, Self::ensure_initialized(&env));
        Self::read_balance(&env, &user)
    }

    /// Pause all wrap/unwrap and transfer operations. Requires Pauser role.
    pub fn pause(env: Env) -> Result<(), WrapperError> {
        let current_admin = Self::read_admin(&env)?;
        if bc_forge_lifecycle::is_paused(&env) {
            return Err(WrapperError::AlreadyPaused);
        }
        bc_forge_lifecycle::pause(env.clone(), current_admin.clone());
        events::emit_paused(&env, &current_admin);
        Ok(())
    }

    /// Unpause operations. Requires Pauser role.
    pub fn unpause(env: Env) -> Result<(), WrapperError> {
        let current_admin = Self::read_admin(&env)?;
        if !bc_forge_lifecycle::is_paused(&env) {
            return Err(WrapperError::NotPaused);
        }
        bc_forge_lifecycle::unpause(env.clone(), current_admin.clone());
        events::emit_unpaused(&env, &current_admin);
        Ok(())
    }

    /// Pause operations using a specific caller address (must have Pauser role).
    pub fn pause_as(env: Env, caller: Address) -> Result<(), WrapperError> {
        Self::ensure_initialized(&env)?;
        if bc_forge_lifecycle::is_paused(&env) {
            return Err(WrapperError::AlreadyPaused);
        }
        bc_forge_lifecycle::pause(env.clone(), caller.clone());
        events::emit_paused(&env, &caller);
        Ok(())
    }

    /// Unpause operations using a specific caller address (must have Pauser role).
    pub fn unpause_as(env: Env, caller: Address) -> Result<(), WrapperError> {
        Self::ensure_initialized(&env)?;
        if !bc_forge_lifecycle::is_paused(&env) {
            return Err(WrapperError::NotPaused);
        }
        bc_forge_lifecycle::unpause(env.clone(), caller.clone());
        events::emit_unpaused(&env, &caller);
        Ok(())
    }

    /// Distributes rewards into the vault/wrapper contract without issuing new shares.
    ///
    /// Transfers `amount` of the underlying token from `caller` into this contract,
    /// increasing total underlying assets while leaving total share supply unchanged.
    /// This updates the exchange rate and increases the value of existing shares.
    ///
    /// # Arguments
    /// * `env`    - The Soroban environment.
    /// * `caller` - Address providing the reward capital.
    /// * `amount` - Amount of underlying tokens to distribute as rewards.
    ///
    /// # Errors
    /// * Returns [`WrapperError::NotInitialized`] if contract is uninitialized.
    /// * Returns [`WrapperError::ContractPaused`] if operations are paused.
    /// * Returns [`WrapperError::InvalidAmount`] if amount is non-positive, or if
    ///   syncing `pending_rewards` would overflow `i128`.
    pub fn distribute_rewards(env: Env, caller: Address, amount: i128) -> Result<(), WrapperError> {
        Self::ensure_initialized(&env)?;
        Self::ensure_not_paused(&env)?;
        caller.require_auth();

        if amount <= 0 {
            return Err(WrapperError::InvalidAmount);
        }

        Self::acquire_lock(&env)?;

        let underlying_id = Self::read_underlying(&env);
        let underlying_client = TokenClient::new(&env, &underlying_id);

        // Pull underlying tokens from caller into this contract as capital rewards.
        // Token balance increases without increasing wrapper share supply.
        underlying_client.transfer_from(
            &env.current_contract_address(),
            &caller,
            &env.current_contract_address(),
            &amount,
        );

        // Track this distribution as not-yet-compounded (#718). Nothing reads
        // this back into the exchange rate yet — `total_assets`/`calculate_share_price`
        // already reflect the transfer above via the underlying token balance;
        // this is a parallel running total for whatever later compounding step
        // the epic adds.
        let pending_rewards = match Self::read_pending_rewards(&env).checked_add(amount) {
            Some(v) => v,
            None => {
                Self::release_lock(&env);
                return Err(WrapperError::InvalidAmount);
            }
        };
        Self::write_pending_rewards(&env, pending_rewards);

        Self::release_lock(&env);
        events::emit_distribute_rewards(&env, &caller, amount);
        Ok(())
    }

    /// Returns the total underlying token assets held by the vault contract.
    pub fn total_assets(env: Env) -> i128 {
        Self::panic_on_err(&env, Self::ensure_initialized(&env));
        Self::read_total_assets(&env)
    }

    /// Returns the cumulative underlying tokens distributed via
    /// [`WrapperContract::distribute_rewards`] that have not yet been compounded.
    ///
    /// @notice This is a running total incremented on every `distribute_rewards`
    ///         call; nothing in this contract consumes or resets it yet.
    /// @param env The Soroban environment.
    /// @return The pending (not-yet-compounded) reward amount, in underlying tokens.
    pub fn pending_rewards(env: Env) -> i128 {
        Self::panic_on_err(&env, Self::ensure_initialized(&env));
        Self::read_pending_rewards(&env)
    }

    /// Calculates the current vault share price:
    /// `(total_assets + OFFSET) / (total_shares + OFFSET)`.
    ///
    /// `OFFSET` is [`math::VIRTUAL_OFFSET`]. The price is the amount of
    /// underlying tokens each outstanding vault share is entitled to, floored.
    /// It rises when rewards are distributed (`distribute_rewards`) by enough
    /// to move that integer ratio, and stays flat on wrap/unwrap at a 1:1 rate.
    ///
    /// # Math safety
    /// The zero-share case is rejected up front with [`WrapperError::ZeroShares`].
    /// The divisor is `total_shares + OFFSET`, which is non-zero whenever
    /// `total_shares` is non-negative, so this function cannot divide by zero.
    ///
    /// # Errors
    /// * [`WrapperError::NotInitialized`] if the contract is uninitialized.
    /// * [`WrapperError::ZeroShares`] if there are no outstanding vault shares.
    /// * [`WrapperError::InvalidAmount`] if the offset addition overflows.
    ///
    /// @param env The Soroban environment.
    /// @return `Ok(share_price)` where
    ///         `share_price = (total_assets + OFFSET) / (total_shares + OFFSET)`
    ///         (integer division, rounded down), or an error as documented above.
    pub fn calculate_share_price(env: Env) -> Result<i128, WrapperError> {
        Self::ensure_initialized(&env)?;

        let total_shares = Self::read_supply(&env);
        if total_shares == 0 {
            return Err(WrapperError::ZeroShares);
        }

        let total_tokens = Self::read_total_assets(&env);
        math::share_price(total_tokens, total_shares).ok_or(WrapperError::InvalidAmount)
    }

    /// Calculates the pro-rata reward entitlement for a given amount of shares:
    /// `rewards = user_shares * (total_tokens + OFFSET) / (total_shares + OFFSET)`.
    ///
    /// `OFFSET` is [`math::VIRTUAL_OFFSET`]. This is a read-only preview of what
    /// [`WrapperContract::withdraw`] would pay out for `user_shares` right now —
    /// it does not burn shares or move tokens. It is deliberately computed
    /// directly from the totals rather than via
    /// `user_shares * calculate_share_price()`: multiplying by the per-share
    /// price first floors twice (once computing the price, once multiplying it
    /// back out), which under-reports the entitlement whenever `total_tokens +
    /// OFFSET` isn't an exact multiple of `total_shares + OFFSET`. Multiplying
    /// before dividing floors only once, matching `withdraw`'s payout exactly.
    ///
    /// # Math safety
    /// `user_shares * total_tokens` uses [`i128::checked_mul`], so a value large
    /// enough to overflow `i128` is rejected as [`WrapperError::InvalidAmount`]
    /// rather than wrapping. The subsequent division uses
    /// [`i128::checked_div`]; `total_shares == 0` is rejected up front, so it
    /// can never panic on a divide-by-zero.
    ///
    /// # Arguments
    /// * `env`         - The Soroban environment.
    /// * `user_shares` - The hypothetical share amount to price out. Must be
    ///   non-negative.
    ///
    /// # Errors
    /// * [`WrapperError::NotInitialized`] if the contract is uninitialized.
    /// * [`WrapperError::InvalidAmount`] if `user_shares` is negative, or if
    ///   `user_shares * total_tokens` overflows `i128`.
    /// * [`WrapperError::ZeroShares`] if there are no outstanding vault shares.
    ///
    /// @param env The Soroban environment.
    /// @param user_shares The share amount to price out; must be non-negative.
    /// @return `Ok(rewards)` where
    ///         `rewards = user_shares * (total_tokens + OFFSET) / (total_shares + OFFSET)`
    ///         (integer division, rounded down), or an error as documented above.
    pub fn calculate_rewards(env: Env, user_shares: i128) -> Result<i128, WrapperError> {
        Self::ensure_initialized(&env)?;

        if user_shares < 0 {
            return Err(WrapperError::InvalidAmount);
        }

        let total_shares = Self::read_supply(&env);
        if total_shares == 0 {
            return Err(WrapperError::ZeroShares);
        }

        // Zero shares queried is an empty claim, not a math error. The
        // conversion helper rejects a non-positive share amount.
        if user_shares == 0 {
            return Ok(0);
        }

        let total_tokens = Self::read_total_assets(&env);
        math::convert_to_assets(user_shares, total_shares, total_tokens)
            .ok_or(WrapperError::InvalidAmount)
    }

    /// Configures the withdrawal cooldown mode and per-user emergency cap. Admin-only.
    pub fn set_cooldown_config(
        env: Env,
        caller: Address,
        config: CooldownConfig,
    ) -> Result<(), WrapperError> {
        Self::ensure_initialized(&env)?;
        admin::require_admin(&env, &caller);

        if config.emergency_cap < 0 {
            return Err(WrapperError::InvalidAmount);
        }

        Self::write_cooldown_config(&env, &config);
        events::emit_cooldown_config_set(&env, &caller, &config);
        Ok(())
    }

    /// Returns the current withdrawal cooldown and emergency cap configuration.
    pub fn get_cooldown_config(env: Env) -> Result<CooldownConfig, WrapperError> {
        Self::ensure_initialized(&env)?;
        Ok(Self::read_cooldown_config(&env))
    }

    /// Returns any pending queued withdrawal for `user`.
    pub fn get_queued_withdrawal(
        env: Env,
        user: Address,
    ) -> Result<Option<QueuedWithdrawal>, WrapperError> {
        Self::ensure_initialized(&env)?;
        Ok(Self::read_queued_withdrawal(&env, &user))
    }

    /// Claim a queued withdrawal after the cooldown release ledger has passed.
    pub fn claim_withdrawal(env: Env, caller: Address) -> Result<i128, WrapperError> {
        Self::ensure_initialized(&env)?;
        Self::ensure_not_paused(&env)?;
        caller.require_auth();

        let queued =
            Self::read_queued_withdrawal(&env, &caller).ok_or(WrapperError::NoQueuedWithdrawal)?;

        if env.ledger().sequence() < queued.release_ledger {
            return Err(WrapperError::CooldownNotMet);
        }

        Self::acquire_lock(&env)?;
        Self::remove_queued_withdrawal(&env, &caller);

        let underlying_id = Self::read_underlying(&env);
        let underlying_client = TokenClient::new(&env, &underlying_id);
        underlying_client.transfer(&env.current_contract_address(), &caller, &queued.amount);

        Self::release_lock(&env);
        events::emit_withdraw(&env, &caller, queued.shares, queued.amount);
        events::emit_claim(&env, &caller, queued.shares, queued.amount);
        Ok(queued.amount)
    }

    /// Claim a partial (or full) portion of a queued withdrawal after the
    /// cooldown release ledger has passed.
    ///
    /// Proportionally calculates the underlying payout for `shares_to_claim`,
    /// deducts the claimed shares and payout from the stored
    /// [`QueuedWithdrawal`] (removing it when fully claimed), and transfers
    /// the underlying tokens to `caller`.
    pub fn claim_withdrawal_partial(
        env: Env,
        caller: Address,
        shares_to_claim: i128,
    ) -> Result<i128, WrapperError> {
        Self::ensure_initialized(&env)?;
        Self::ensure_not_paused(&env)?;
        caller.require_auth();

        if shares_to_claim <= 0 {
            return Err(WrapperError::InvalidAmount);
        }

        let queued =
            Self::read_queued_withdrawal(&env, &caller).ok_or(WrapperError::NoQueuedWithdrawal)?;

        if env.ledger().sequence() < queued.release_ledger {
            return Err(WrapperError::CooldownNotMet);
        }

        if shares_to_claim > queued.shares {
            return Err(WrapperError::InvalidAmount);
        }

        let payout_amount = if shares_to_claim == queued.shares {
            queued.amount
        } else {
            let proportional = math::mul_div_down(queued.amount, shares_to_claim, queued.shares)
                .ok_or(WrapperError::InvalidAmount)?;
            if proportional <= 0 {
                return Err(WrapperError::InvalidAmount);
            }
            proportional
        };

        Self::acquire_lock(&env)?;
        if shares_to_claim == queued.shares {
            Self::remove_queued_withdrawal(&env, &caller);
        } else {
            let updated = QueuedWithdrawal {
                shares: queued.shares - shares_to_claim,
                amount: queued.amount - payout_amount,
                release_ledger: queued.release_ledger,
            };
            Self::write_queued_withdrawal(&env, &caller, &updated);
        }

        let underlying_id = Self::read_underlying(&env);
        let underlying_client = TokenClient::new(&env, &underlying_id);
        underlying_client.transfer(&env.current_contract_address(), &caller, &payout_amount);

        Self::release_lock(&env);
        events::emit_withdraw(&env, &caller, shares_to_claim, payout_amount);
        Ok(payout_amount)
    }

    /// Withdraw `shares` of wrapped tokens and receive a proportional share of
    /// the vault's underlying assets, including any accrued yield.
    ///
    /// Burns `shares` from `caller` and transfers
    /// `tokens_out = shares * (total_assets + OFFSET) / (total_shares + OFFSET)`
    /// underlying tokens back to `caller`, where `OFFSET` is
    /// [`math::VIRTUAL_OFFSET`].
    ///
    /// When cooldown mode is ON, records a queued withdrawal and defers token transfer
    /// until [`claim_withdrawal`] is called at or after the release ledger.
    ///
    /// # Security
    /// Protected by a reentrancy guard.
    pub fn withdraw(env: Env, caller: Address, shares: i128) -> Result<i128, WrapperError> {
        Self::ensure_initialized(&env)?;
        Self::ensure_not_paused(&env)?;
        caller.require_auth();

        if shares == 0 {
            if Self::read_queued_withdrawal(&env, &caller).is_some() {
                return Self::claim_withdrawal(env, caller);
            } else {
                return Err(WrapperError::InvalidAmount);
            }
        }

        if shares < 0 {
            return Err(WrapperError::InvalidAmount);
        }

        if Self::read_queued_withdrawal(&env, &caller).is_some() {
            return Err(WrapperError::CooldownNotMet);
        }

        // #730 – enforce the deposit time lockup: revert while the caller's
        // deposit is still locked (current ledger timestamp < unlock time).
        Self::require_unlocked(&env, &caller)?;

        let balance = Self::read_balance(&env, &caller);
        if balance < shares {
            return Err(WrapperError::InsufficientBalance);
        }

        Self::acquire_lock(&env)?;

        let underlying_id = Self::read_underlying(&env);
        let underlying_client = TokenClient::new(&env, &underlying_id);

        // Pay out a pro-rata share of the vault's underlying assets so rewards
        // distributed via `distribute_rewards` accrue to withdrawing users.
        // The virtual offset is included on both sides; round down to favor
        // the protocol.
        let total_shares = Self::read_supply(&env);
        let total_assets = underlying_client.balance(&env.current_contract_address());
        let tokens_out = math::convert_to_assets(shares, total_shares, total_assets)
            .unwrap_or_else(|| soroban_sdk::panic_with_error!(&env, WrapperError::InvalidAmount));

        if tokens_out <= 0 {
            Self::release_lock(&env);
            return Err(WrapperError::InvalidAmount);
        }

        let config = Self::read_cooldown_config(&env);
        if let Err(e) = Self::check_and_update_emergency_cap(&env, &caller, tokens_out, &config) {
            Self::release_lock(&env);
            return Err(e);
        }

        // Burn shares
        Self::write_balance(&env, &caller, balance - shares);
        Self::write_supply(&env, total_shares - shares);

        if config.enabled {
            let release_ledger = env
                .ledger()
                .sequence()
                .saturating_add(config.cooldown_ledgers);
            let queued = QueuedWithdrawal {
                shares,
                amount: tokens_out,
                release_ledger,
            };
            Self::write_queued_withdrawal(&env, &caller, &queued);
            Self::release_lock(&env);
            events::emit_withdraw_queued(&env, &caller, shares, tokens_out, release_ledger);
            Ok(0)
        } else {
            underlying_client.transfer(&env.current_contract_address(), &caller, &tokens_out);
            Self::release_lock(&env);
            events::emit_withdraw(&env, &caller, shares, tokens_out);
            Ok(tokens_out)
        }
    }

    /// Withdraw shares while enforcing a minimum number of underlying assets out.
    ///
    /// This is a thin, slippage-aware wrapper around [`WrapperContract::withdraw`].
    /// The underlying withdrawal is executed first; if the amount of assets
    /// returned is below `min_assets_out` the call returns
    /// [`WrapperError::SlippageExceeded`]. Returning the error from the same
    /// contract invocation reverts the entire withdrawal atomically, so no
    /// shares are burned and no tokens are moved when the bound is violated.
    ///
    /// `withdraw` itself is left unchanged, so existing callers remain backward
    /// compatible. In cooldown mode `withdraw` queues the payout and returns
    /// `0`; callers that need a payout guarantee should not combine that mode
    /// with a positive `min_assets_out`.
    ///
    /// # Arguments
    /// * `env`            - The Soroban environment.
    /// * `caller`         - Address whose shares are burned; must authorize the call.
    /// * `shares`         - Number of vault shares to withdraw.
    /// * `min_assets_out` - Minimum acceptable underlying asset amount. A
    ///                      non-positive bound disables the slippage check.
    ///
    /// # Returns
    /// The amount of underlying assets returned by [`WrapperContract::withdraw`].
    ///
    /// # Errors
    /// Any error from [`WrapperContract::withdraw`], or
    /// [`WrapperError::SlippageExceeded`] when `assets_out < min_assets_out`.
    pub fn withdraw_with_slippage(
        env: Env,
        caller: Address,
        shares: i128,
        min_assets_out: i128,
    ) -> Result<i128, WrapperError> {
        let assets_out = Self::withdraw(env.clone(), caller, shares)?;
        if assets_out < min_assets_out {
            return Err(WrapperError::SlippageExceeded);
        }
        Ok(assets_out)
    }

    /// Enforce the deposit time lockup: records the timestamp at which `user`'s
    /// deposit becomes withdrawable.
    ///
    /// While `env.ledger().timestamp() < unlock_timestamp`, the
    /// [`WrapperContract::require_unlocked`] guard makes `withdraw` revert with
    /// [`WrapperError::TokensLocked`]. An unlock timestamp at or before the
    /// current ledger time is accepted and simply means the deposit is already
    /// unlocked.
    ///
    /// # Arguments
    /// * `env`              - The Soroban environment.
    /// * `caller`           - Address invoking the call; must hold the Admin role.
    /// * `user`             - Address whose deposit is being time-locked.
    /// * `unlock_timestamp` - Unix timestamp (seconds since epoch) at which the
    ///   deposit becomes withdrawable.
    ///
    /// # Errors
    /// * Returns [`WrapperError::NotInitialized`] if the contract is uninitialized.
    /// * Panics with `AdminError::UnauthorizedRole` if `caller` is not the admin.
    pub fn set_unlock_time(
        env: Env,
        caller: Address,
        user: Address,
        unlock_timestamp: u64,
    ) -> Result<(), WrapperError> {
        Self::ensure_initialized(&env)?;
        admin::require_admin(&env, &caller);
        Self::write_unlock_time(&env, &user, unlock_timestamp);
        events::emit_unlock_time_set(&env, &caller, &user, unlock_timestamp);
        Ok(())
    }

    /// Removes the deposit lockup for `user`, immediately permitting
    /// withdrawals again. Admin-only.
    ///
    /// # Arguments
    /// * `env`    - The Soroban environment.
    /// * `caller` - Address invoking the call; must hold the Admin role.
    /// * `user`   - Address whose deposit lockup is being cleared.
    ///
    /// # Errors
    /// * Returns [`WrapperError::NotInitialized`] if the contract is uninitialized.
    /// * Panics with `AdminError::UnauthorizedRole` if `caller` is not the admin.
    pub fn clear_unlock_time(env: Env, caller: Address, user: Address) -> Result<(), WrapperError> {
        Self::ensure_initialized(&env)?;
        admin::require_admin(&env, &caller);
        Self::remove_unlock_time(&env, &user);
        events::emit_unlock_time_cleared(&env, &caller, &user);
        Ok(())
    }
    /// Returns the timestamp at which `user`'s deposit becomes withdrawable,
    /// or `None` when no lockup is recorded for the user.
    pub fn get_unlock_time(env: Env, user: Address) -> Option<u64> {
        Self::panic_on_err(&env, Self::ensure_initialized(&env));
        Self::read_unlock_time(&env, &user)
    }

    /// Sets the vault parameters, deposit limits, exchange rate, and fee accumulation state.
    ///
    /// # Arguments
    /// * `env`    - The Soroban environment.
    /// * `caller` - Address calling this function; must have Admin authorization.
    /// * `state`  - The complete [`VaultState`] configuration.
    ///
    /// # Errors
    /// * Returns [`WrapperError::NotInitialized`] if contract is uninitialized.
    /// * Returns [`WrapperError::InvalidVaultState`] if `fee_rate_bps > 10_000`, `min_deposit < 0`,
    ///   `max_deposit < min_deposit`, `exchange_rate <= 0`, or `accumulated_fees < 0`.
    pub fn set_vault_state(
        env: Env,
        caller: Address,
        state: VaultState,
    ) -> Result<(), WrapperError> {
        Self::ensure_initialized(&env)?;
        admin::require_admin(&env, &caller);

        if state.fee_rate_bps > 10_000
            || state.min_deposit < 0
            || state.max_deposit < state.min_deposit
            || state.exchange_rate <= 0
            || state.accumulated_fees < 0
        {
            return Err(WrapperError::InvalidVaultState);
        }

        Self::write_vault_state(&env, &state);
        events::emit_vault_state_set(&env, &caller, &state);
        Ok(())
    }

    /// Returns the current vault parameters and accumulation state.
    ///
    /// # Errors
    /// * Returns [`WrapperError::NotInitialized`] if contract is uninitialized.
    /// * Returns [`WrapperError::VaultStateNotSet`] if the vault state has not been configured.
    pub fn get_vault_state(env: Env) -> Result<VaultState, WrapperError> {
        Self::ensure_initialized(&env)?;
        Self::read_vault_state(&env)
    }

    /// Returns the contract version string.
    pub fn version(env: Env) -> String {
        String::from_str(&env, "1.0.0")
    }

    /// Converts underlying assets to vault shares, strictly rounding down (floor).
    ///
    /// # Errors
    /// * Returns [`WrapperError::NotInitialized`] if contract is uninitialized.
    /// * Returns [`WrapperError::InvalidAmount`] if amount is non-positive or overflows.
    pub fn convert_to_shares(env: Env, assets: i128) -> Result<i128, WrapperError> {
        Self::ensure_initialized(&env)?;
        if assets <= 0 {
            return Err(WrapperError::InvalidAmount);
        }
        let underlying_id = Self::read_underlying(&env);
        let underlying_client = TokenClient::new(&env, &underlying_id);
        let underlying_decimals = underlying_client.decimals();
        Self::calc_shares_for_assets(&env, underlying_decimals, assets)
            .ok_or(WrapperError::InvalidAmount)
    }

    /// Converts vault shares to underlying assets, strictly rounding down (floor).
    ///
    /// # Errors
    /// * Returns [`WrapperError::NotInitialized`] if contract is uninitialized.
    /// * Returns [`WrapperError::InvalidAmount`] if amount is non-positive or overflows.
    pub fn convert_to_assets(env: Env, shares: i128) -> Result<i128, WrapperError> {
        Self::ensure_initialized(&env)?;
        if shares <= 0 {
            return Err(WrapperError::InvalidAmount);
        }
        let underlying_id = Self::read_underlying(&env);
        let underlying_client = TokenClient::new(&env, &underlying_id);
        let underlying_decimals = underlying_client.decimals();
        Self::calc_assets_for_shares(&env, underlying_decimals, shares)
            .ok_or(WrapperError::InvalidAmount)
    }

    /// Simulates a deposit and returns the number of shares that would be minted, rounding down.
    pub fn preview_deposit(env: Env, assets: i128) -> Result<i128, WrapperError> {
        Self::convert_to_shares(env, assets)
    }

    /// Simulates a withdrawal and returns the number of assets that would be returned, rounding down.
    pub fn preview_withdraw(env: Env, shares: i128) -> Result<i128, WrapperError> {
        Self::convert_to_assets(env, shares)
    }
}

// ─── SEP-41 TokenInterface ────────────────────────────────────────────────────

#[contractimpl]
impl TokenInterface for WrapperContract {
    fn allowance(env: Env, from: Address, spender: Address) -> i128 {
        Self::panic_on_err(&env, Self::ensure_initialized(&env));
        Self::read_allowance(&env, &from, &spender)
    }

    fn approve(env: Env, from: Address, spender: Address, amount: i128, exp: u32) {
        Self::panic_on_err(&env, Self::ensure_initialized(&env));
        from.require_auth();
        if amount < 0 {
            soroban_sdk::panic_with_error!(&env, WrapperError::InvalidAmount);
        }
        Self::write_allowance(&env, &from, &spender, amount, exp);
        events::emit_approve(&env, &from, &spender, amount);
    }

    fn balance(env: Env, id: Address) -> i128 {
        Self::panic_on_err(&env, Self::ensure_initialized(&env));
        Self::read_balance(&env, &id)
    }

    fn transfer(env: Env, from: Address, to: Address, amount: i128) {
        Self::panic_on_err(&env, Self::ensure_initialized(&env));
        Self::panic_on_err(&env, Self::ensure_not_paused(&env));
        from.require_auth();

        if amount <= 0 {
            soroban_sdk::panic_with_error!(&env, WrapperError::InvalidAmount);
        }

        Self::panic_on_err(&env, Self::move_balance(&env, &from, &to, amount));
        events::emit_transfer(&env, &from, &to, amount);
    }

    fn transfer_from(env: Env, spender: Address, from: Address, to: Address, amount: i128) {
        Self::panic_on_err(&env, Self::ensure_initialized(&env));
        Self::panic_on_err(&env, Self::ensure_not_paused(&env));
        spender.require_auth();

        if amount <= 0 {
            soroban_sdk::panic_with_error!(&env, WrapperError::InvalidAmount);
        }

        let allowance = Self::read_allowance(&env, &from, &spender);
        if allowance < amount {
            soroban_sdk::panic_with_error!(&env, WrapperError::InsufficientAllowance);
        }

        Self::panic_on_err(&env, Self::move_balance(&env, &from, &to, amount));
        // Preserve expiration when reducing allowance
        let exp = env
            .storage()
            .persistent()
            .get::<_, u32>(&DataKey::AllowanceExp(from.clone(), spender.clone()))
            .unwrap_or(0);
        Self::write_allowance(&env, &from, &spender, allowance - amount, exp);
        events::emit_transfer_from(&env, &spender, &from, &to, amount);
    }

    fn burn(env: Env, from: Address, amount: i128) {
        Self::panic_on_err(&env, Self::ensure_initialized(&env));
        Self::panic_on_err(&env, Self::ensure_not_paused(&env));
        from.require_auth();

        if amount <= 0 {
            soroban_sdk::panic_with_error!(&env, WrapperError::InvalidAmount);
        }

        let balance = Self::read_balance(&env, &from);
        if balance < amount {
            soroban_sdk::panic_with_error!(&env, WrapperError::InsufficientBalance);
        }

        Self::write_balance(&env, &from, balance - amount);
        Self::write_supply(&env, Self::read_supply(&env) - amount);
        events::emit_burn(&env, &from, amount);
    }

    fn burn_from(env: Env, spender: Address, from: Address, amount: i128) {
        Self::panic_on_err(&env, Self::ensure_initialized(&env));
        Self::panic_on_err(&env, Self::ensure_not_paused(&env));
        spender.require_auth();

        if amount <= 0 {
            soroban_sdk::panic_with_error!(&env, WrapperError::InvalidAmount);
        }

        let allowance = Self::read_allowance(&env, &from, &spender);
        if allowance < amount {
            soroban_sdk::panic_with_error!(&env, WrapperError::InsufficientAllowance);
        }

        let balance = Self::read_balance(&env, &from);
        if balance < amount {
            soroban_sdk::panic_with_error!(&env, WrapperError::InsufficientBalance);
        }

        let exp = env
            .storage()
            .persistent()
            .get::<_, u32>(&DataKey::AllowanceExp(from.clone(), spender.clone()))
            .unwrap_or(0);
        Self::write_allowance(&env, &from, &spender, allowance - amount, exp);
        Self::write_balance(&env, &from, balance - amount);
        Self::write_supply(&env, Self::read_supply(&env) - amount);
        events::emit_burn(&env, &from, amount);
    }

    fn decimals(env: Env) -> u32 {
        Self::panic_on_err(&env, Self::ensure_initialized(&env));
        Self::wrapper_decimals(&env)
    }

    fn name(env: Env) -> String {
        Self::panic_on_err(&env, Self::ensure_initialized(&env));
        env.storage()
            .instance()
            .get(&DataKey::Name)
            .unwrap_or_else(|| String::from_str(&env, "Wrapped Token"))
    }

    fn symbol(env: Env) -> String {
        Self::panic_on_err(&env, Self::ensure_initialized(&env));
        env.storage()
            .instance()
            .get(&DataKey::Symbol)
            .unwrap_or_else(|| String::from_str(&env, "wTKN"))
    }
}
