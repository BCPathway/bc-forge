// SPDX-License-Identifier: MIT
//! # bc-forge Rate Limiting Contract
//!
//! Implements rate limiting for token operations to prevent abuse.
//! Supports both global and per-address rate limits with configurable time windows.

#![no_std]

use bc_forge_admin as admin;
use soroban_sdk::{contract, contracterror, contractimpl, contracttype, Address, Env, String};

/// Typed errors for rate-limit configuration.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[contracterror]
#[repr(u32)]
pub enum RateLimitError {
    /// Rate limit must be greater than zero.
    ZeroLimit = 1,
    /// Rate limit window duration must be greater than zero.
    ZeroWindow = 2,
}

#[derive(Clone)]
#[contracttype]
pub enum DataKey {
    /// Global rate limit configuration: (operation_type) → (limit, window_seconds)
    GlobalRateLimit(String),
    /// Per-address rate limit configuration: (address, operation_type) → (limit, window_seconds)
    AddressRateLimit(Address, String),
    /// Last reset timestamp for global limits: (operation_type) → timestamp
    GlobalLastReset(String),
    /// Last reset timestamp for address limits: (address, operation_type) → timestamp
    AddressLastReset(Address, String),
    /// Current count for global limits: (operation_type) → count
    GlobalCount(String),
    /// Current count for address limits: (address, operation_type) → count
    AddressCount(Address, String),
}

#[derive(Clone, Debug, PartialEq)]
#[contracttype]
pub struct RateLimitConfig {
    pub limit: u64,
    pub window_seconds: u64,
}

#[derive(Clone, Debug, PartialEq)]
#[contracttype]
pub struct RateLimitState {
    pub count: u64,
    pub last_reset: u64,
}

#[contract]
pub struct BcForgeRateLimit;

impl BcForgeRateLimit {
    fn get_current_timestamp(env: &Env) -> u64 {
        env.ledger().timestamp()
    }

    fn get_global_config(env: &Env, operation_type: &String) -> Option<RateLimitConfig> {
        env.storage()
            .instance()
            .get::<_, RateLimitConfig>(&DataKey::GlobalRateLimit(operation_type.clone()))
    }

    fn get_address_config(
        env: &Env,
        address: &Address,
        operation_type: &String,
    ) -> Option<RateLimitConfig> {
        env.storage()
            .persistent()
            .get::<_, RateLimitConfig>(&DataKey::AddressRateLimit(
                address.clone(),
                operation_type.clone(),
            ))
    }

    fn get_global_state(env: &Env, operation_type: &String) -> RateLimitState {
        env.storage()
            .instance()
            .get::<_, RateLimitState>(&DataKey::GlobalCount(operation_type.clone()))
            .unwrap_or(RateLimitState {
                count: 0,
                last_reset: 0,
            })
    }

    fn get_address_state(env: &Env, address: &Address, operation_type: &String) -> RateLimitState {
        env.storage()
            .persistent()
            .get::<_, RateLimitState>(&DataKey::AddressCount(
                address.clone(),
                operation_type.clone(),
            ))
            .unwrap_or(RateLimitState {
                count: 0,
                last_reset: 0,
            })
    }

    fn reset_window(current_time: u64, config: &RateLimitConfig, state: &mut RateLimitState) {
        if let Some(elapsed) = current_time.checked_sub(state.last_reset) {
            if elapsed >= config.window_seconds {
                state.count = 0;
                state.last_reset = current_time;
            }
        }
    }

    fn save_global_state(env: &Env, operation_type: &String, state: &RateLimitState) {
        env.storage()
            .instance()
            .set(&DataKey::GlobalCount(operation_type.clone()), state);
    }

    fn save_address_state(
        env: &Env,
        address: &Address,
        operation_type: &String,
        state: &RateLimitState,
    ) {
        let key = DataKey::AddressCount(address.clone(), operation_type.clone());
        env.storage().persistent().set(&key, state);
        env.storage()
            .persistent()
            .extend_ttl(&key, 100_000, 200_000);
    }

    fn save_address_config(
        env: &Env,
        address: &Address,
        operation_type: &String,
        config: &RateLimitConfig,
    ) {
        let key = DataKey::AddressRateLimit(address.clone(), operation_type.clone());
        env.storage().persistent().set(&key, config);
        env.storage()
            .persistent()
            .extend_ttl(&key, 100_000, 200_000);
    }

    /// Check if the operation is allowed based on rate limits.
    /// Returns true if allowed, false if rate limited.
    ///
    /// Authorization: when an address is supplied it must authorize the call,
    /// preventing unprivileged callers from consuming another address's quota.
    pub fn internal_check_rate_limit(
        env: &Env,
        address: Option<&Address>,
        operation_type: &String,
        _amount: u64,
    ) -> bool {
        if let Some(addr) = address {
            addr.require_auth();
        }

        let current_time = Self::get_current_timestamp(env);

        let global_config = Self::get_global_config(env, operation_type);
        let mut global_state = global_config
            .as_ref()
            .map(|_| Self::get_global_state(env, operation_type));
        if let (Some(config), Some(state)) = (global_config.as_ref(), global_state.as_mut()) {
            Self::reset_window(current_time, config, state);
            if state.count >= config.limit {
                return false;
            }
        }

        let address_config =
            address.and_then(|addr| Self::get_address_config(env, addr, operation_type));
        let mut address_state = match (address, address_config.as_ref()) {
            (Some(addr), Some(_)) => Some(Self::get_address_state(env, addr, operation_type)),
            _ => None,
        };
        if let (Some(config), Some(state)) = (address_config.as_ref(), address_state.as_mut()) {
            Self::reset_window(current_time, config, state);
            if state.count >= config.limit {
                return false;
            }
        }

        if let (Some(_config), Some(state)) = (global_config.as_ref(), global_state.as_mut()) {
            state.count = state.count.saturating_add(1);
            Self::save_global_state(env, operation_type, state);
        }

        if let (Some(addr), Some(_config), Some(state)) =
            (address, address_config.as_ref(), address_state.as_mut())
        {
            state.count = state.count.saturating_add(1);
            Self::save_address_state(env, addr, operation_type, state);
        }

        true
    }

    fn validate_config(limit: u64, window_seconds: u64) -> Result<(), RateLimitError> {
        if limit == 0 {
            return Err(RateLimitError::ZeroLimit);
        }
        if window_seconds == 0 {
            return Err(RateLimitError::ZeroWindow);
        }
        Ok(())
    }

    /// Set global rate limit for an operation type
    pub fn internal_set_global_rate_limit(
        env: &Env,
        operation_type: &String,
        limit: u64,
        window_seconds: u64,
    ) -> Result<(), RateLimitError> {
        Self::validate_config(limit, window_seconds)?;
        let config = RateLimitConfig {
            limit,
            window_seconds,
        };
        env.storage()
            .instance()
            .set(&DataKey::GlobalRateLimit(operation_type.clone()), &config);
        Ok(())
    }

    /// Set per-address rate limit for an operation type
    pub fn internal_set_address_rate_limit(
        env: &Env,
        address: &Address,
        operation_type: &String,
        limit: u64,
        window_seconds: u64,
    ) -> Result<(), RateLimitError> {
        Self::validate_config(limit, window_seconds)?;
        let config = RateLimitConfig {
            limit,
            window_seconds,
        };
        Self::save_address_config(env, address, operation_type, &config);
        Ok(())
    }
}

#[contractimpl]
impl BcForgeRateLimit {
    /// Check if the operation is allowed based on rate limits
    /// Returns true if allowed, false if rate limited
    pub fn check_rate_limit(
        env: Env,
        address: Option<Address>,
        operation_type: soroban_sdk::String,
        _amount: u64,
    ) -> bool {
        let address_ref = address.as_ref();
        BcForgeRateLimit::internal_check_rate_limit(&env, address_ref, &operation_type, _amount)
    }

    /// Set global rate limit for an operation type
    pub fn set_global_rate_limit(
        env: Env,
        caller: Address,
        operation_type: soroban_sdk::String,
        limit: u64,
        window_seconds: u64,
    ) -> Result<(), RateLimitError> {
        admin::require_role_guard(&env, admin::Role::Admin, &caller);
        BcForgeRateLimit::internal_set_global_rate_limit(
            &env,
            &operation_type,
            limit,
            window_seconds,
        )
    }

    /// Set per-address rate limit for an operation type
    pub fn set_address_rate_limit(
        env: Env,
        caller: Address,
        address: Address,
        operation_type: soroban_sdk::String,
        limit: u64,
        window_seconds: u64,
    ) -> Result<(), RateLimitError> {
        admin::require_role_guard(&env, admin::Role::Admin, &caller);
        BcForgeRateLimit::internal_set_address_rate_limit(
            &env,
            &address,
            &operation_type,
            limit,
            window_seconds,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use soroban_sdk::testutils::{Address as _, Ledger as _};
    use soroban_sdk::{contract, contractimpl};

    #[contract]
    struct AdminContract;

    #[contractimpl]
    impl AdminContract {
        pub fn set_admin(env: Env, admin: Address) {
            admin::set_admin(&env, &admin);
        }

        pub fn grant_role(env: Env, caller: Address, role: admin::Role, address: Address) {
            admin::grant_role(&env, &caller, role, &address);
        }
    }

    #[contract]
    struct RateLimitContract;

    #[contractimpl]
    impl RateLimitContract {
        pub fn set_admin_rl(env: Env, admin: Address) {
            admin::set_admin(&env, &admin);
        }

        pub fn set_global_rate_limit(
            env: Env,
            caller: Address,
            operation_type: soroban_sdk::String,
            limit: u64,
            window_seconds: u64,
        ) -> Result<(), RateLimitError> {
            super::BcForgeRateLimit::set_global_rate_limit(
                env,
                caller,
                operation_type,
                limit,
                window_seconds,
            )
        }

        pub fn set_address_rate_limit(
            env: Env,
            caller: Address,
            address: Address,
            operation_type: soroban_sdk::String,
            limit: u64,
            window_seconds: u64,
        ) -> Result<(), RateLimitError> {
            super::BcForgeRateLimit::set_address_rate_limit(
                env,
                caller,
                address,
                operation_type,
                limit,
                window_seconds,
            )
        }

        pub fn check_rate_limit(
            env: Env,
            address: Option<Address>,
            operation_type: soroban_sdk::String,
            amount: u64,
        ) -> bool {
            super::BcForgeRateLimit::check_rate_limit(env, address, operation_type, amount)
        }
    }

    fn setup() -> (Env, soroban_sdk::Address, soroban_sdk::Address) {
        let env = Env::default();
        env.mock_all_auths();

        let admin_contract_id = env.register(AdminContract, ());
        let admin_client = AdminContractClient::new(&env, &admin_contract_id);

        let admin_addr = Address::generate(&env);
        admin_client.set_admin(&admin_addr);

        let rate_limit_contract_id = env.register(RateLimitContract, ());
        let rl_client = RateLimitContractClient::new(&env, &rate_limit_contract_id);
        rl_client.set_admin_rl(&admin_addr);
        (env, admin_addr, rate_limit_contract_id)
    }

    #[test]
    fn test_admin_can_set_global_rate_limit() {
        let (env, admin_addr, rate_limit_contract_id) = setup();
        let client = RateLimitContractClient::new(&env, &rate_limit_contract_id);

        let op = soroban_sdk::String::from_str(&env, "mint");
        client.set_global_rate_limit(&admin_addr, &op, &100, &60);

        let result = client.check_rate_limit(&None, &op, &1);
        assert!(result);
    }

    #[test]
    fn test_admin_can_set_address_rate_limit() {
        let (env, admin_addr, rate_limit_contract_id) = setup();
        let client = RateLimitContractClient::new(&env, &rate_limit_contract_id);

        let addr = Address::generate(&env);
        let op = soroban_sdk::String::from_str(&env, "transfer");
        client.set_address_rate_limit(&admin_addr, &addr, &op, &50, &120);

        let result = client.check_rate_limit(&Some(addr), &op, &1);
        assert!(result);
    }

    #[test]
    fn test_unauthorized_caller_rejected_for_global_rate_limit() {
        let env = Env::default();
        env.mock_all_auths();

        let admin_contract_id = env.register(AdminContract, ());
        let admin_client = AdminContractClient::new(&env, &admin_contract_id);

        let admin_addr = Address::generate(&env);
        admin_client.set_admin(&admin_addr);

        let rate_limit_contract_id = env.register(RateLimitContract, ());
        let client = RateLimitContractClient::new(&env, &rate_limit_contract_id);

        let unauthorized = Address::generate(&env);
        let op = soroban_sdk::String::from_str(&env, "mint");

        let result = client.try_set_global_rate_limit(&unauthorized, &op, &100, &60);
        assert_eq!(result, Err(Err(soroban_sdk::InvokeError::Contract(3))));
    }

    #[test]
    fn test_unauthorized_caller_rejected_for_address_rate_limit() {
        let env = Env::default();
        env.mock_all_auths();

        let admin_contract_id = env.register(AdminContract, ());
        let admin_client = AdminContractClient::new(&env, &admin_contract_id);

        let admin_addr = Address::generate(&env);
        admin_client.set_admin(&admin_addr);

        let rate_limit_contract_id = env.register(RateLimitContract, ());
        let client = RateLimitContractClient::new(&env, &rate_limit_contract_id);

        let unauthorized = Address::generate(&env);
        let addr = Address::generate(&env);
        let op = soroban_sdk::String::from_str(&env, "transfer");

        let result = client.try_set_address_rate_limit(&unauthorized, &addr, &op, &50, &120);
        assert_eq!(result, Err(Err(soroban_sdk::InvokeError::Contract(3))));
    }

    #[test]
    fn test_existing_rate_limit_behavior_unchanged() {
        let (env, admin_addr, rate_limit_contract_id) = setup();
        let client = RateLimitContractClient::new(&env, &rate_limit_contract_id);

        let op = soroban_sdk::String::from_str(&env, "mint");
        client.set_global_rate_limit(&admin_addr, &op, &2, &60);

        assert!(client.check_rate_limit(&None, &op, &1));
        assert!(client.check_rate_limit(&None, &op, &1));
        assert!(!client.check_rate_limit(&None, &op, &1));
    }

    #[test]
    fn test_window_reset_near_u64_max_no_overflow_or_premature_reset() {
        let (env, admin_addr, rate_limit_contract_id) = setup();
        let client = RateLimitContractClient::new(&env, &rate_limit_contract_id);

        let op = soroban_sdk::String::from_str(&env, "mint");
        client.set_global_rate_limit(&admin_addr, &op, &1, &10);

        env.ledger().set_timestamp(u64::MAX - 5);
        assert!(client.check_rate_limit(&None, &op, &1));
        assert!(!client.check_rate_limit(&None, &op, &1));

        // Advancing to u64::MAX only elapses 5s (< 10s window), so it must not reset.
        env.ledger().set_timestamp(u64::MAX);
        assert!(!client.check_rate_limit(&None, &op, &1));

        // Per-address limit starting at u64::MAX must also enforce the limit without resetting.
        let addr = Address::generate(&env);
        let transfer_op = soroban_sdk::String::from_str(&env, "transfer");
        client.set_address_rate_limit(&admin_addr, &addr, &transfer_op, &1, &10);
        assert!(client.check_rate_limit(&Some(addr.clone()), &transfer_op, &1));
        assert!(!client.check_rate_limit(&Some(addr), &transfer_op, &1));
    }

    #[test]
    fn test_window_reset_with_max_window_seconds() {
        let (env, admin_addr, rate_limit_contract_id) = setup();
        let client = RateLimitContractClient::new(&env, &rate_limit_contract_id);

        let op = soroban_sdk::String::from_str(&env, "mint");
        client.set_global_rate_limit(&admin_addr, &op, &1, &u64::MAX);

        // Initial state has last_reset = 0; at t = 100, elapsed (100) < u64::MAX.
        env.ledger().set_timestamp(100);
        assert!(client.check_rate_limit(&None, &op, &1));
        assert!(!client.check_rate_limit(&None, &op, &1));

        // At t = u64::MAX, elapsed from 0 is u64::MAX >= u64::MAX, so window resets once.
        env.ledger().set_timestamp(u64::MAX);
        assert!(client.check_rate_limit(&None, &op, &1));
        assert!(!client.check_rate_limit(&None, &op, &1));
    }

    #[test]
    fn test_window_reset_exact_boundary_and_timestamp_regression() {
        let (env, admin_addr, rate_limit_contract_id) = setup();
        let client = RateLimitContractClient::new(&env, &rate_limit_contract_id);

        let op = soroban_sdk::String::from_str(&env, "mint");
        client.set_global_rate_limit(&admin_addr, &op, &1, &60);

        env.ledger().set_timestamp(1000);
        assert!(client.check_rate_limit(&None, &op, &1));

        env.ledger().set_timestamp(1059);
        assert!(!client.check_rate_limit(&None, &op, &1));

        // Exact window boundary (1000 + 60) resets the window.
        env.ledger().set_timestamp(1060);
        assert!(client.check_rate_limit(&None, &op, &1));

        // Timestamp regression (< last_reset) must not underflow or reset the window.
        env.ledger().set_timestamp(1050);
        assert!(!client.check_rate_limit(&None, &op, &1));
    }
}
