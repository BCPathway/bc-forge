// SPDX-License-Identifier: MIT
use crate::{CooldownConfig, VaultState, WrapperContract, WrapperContractClient, WrapperError};
use bc_forge_token::{BcForgeToken, BcForgeTokenClient};
use soroban_sdk::testutils::Address as _;
use soroban_sdk::testutils::Ledger;
use soroban_sdk::{Address, Env, String};

fn setup(
    env: &Env,
) -> (
    WrapperContractClient<'_>,
    BcForgeTokenClient<'_>,
    Address,
    Address,
    Address,
) {
    let admin = Address::generate(env);
    let user = Address::generate(env);

    let underlying_id = env.register(BcForgeToken, ());
    let underlying = BcForgeTokenClient::new(env, &underlying_id);
    underlying.initialize(
        &admin,
        &7,
        &String::from_str(env, "Underlying Token"),
        &String::from_str(env, "UNDER"),
    );
    underlying.set_minter_allowance(&admin, &admin, &i128::MAX);

    let wrapper_id = env.register(WrapperContract, ());
    let wrapper = WrapperContractClient::new(env, &wrapper_id);
    wrapper.initialize(
        &admin,
        &underlying_id,
        &7,
        &String::from_str(env, "Wrapped Token"),
        &String::from_str(env, "wUNDER"),
    );

    (wrapper, underlying, admin, user, wrapper_id)
}

fn setup_and_fund(
    env: &Env,
) -> (
    WrapperContractClient<'_>,
    BcForgeTokenClient<'_>,
    Address,
    Address,
) {
    let (wrapper, underlying, admin, _user, wrapper_id) = setup(env);
    let user = Address::generate(env);

    // Mint underlying tokens directly (admin is the admin of the underlying token)
    underlying.mint(&admin, &user, &10_000_000);

    // Approve wrapper to spend underlying tokens on behalf of user
    underlying.approve(&user, &wrapper_id, &10_000_000, &u32::MAX);

    (wrapper, underlying, admin, user)
}

#[test]
fn test_initialize() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, _user, _wrapper_id) = setup(&env);

    assert_eq!(wrapper.name(), String::from_str(&env, "Wrapped Token"));
    assert_eq!(wrapper.symbol(), String::from_str(&env, "wUNDER"));
    assert_eq!(wrapper.decimals(), 7);
    assert_eq!(wrapper.version(), String::from_str(&env, "1.0.0"));
}

#[test]
fn test_double_initialize_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let underlying_id = env.register(BcForgeToken, ());
    let underlying = BcForgeTokenClient::new(&env, &underlying_id);
    underlying.initialize(
        &admin,
        &7,
        &String::from_str(&env, "Underlying"),
        &String::from_str(&env, "UND"),
    );
    underlying.set_minter_allowance(&admin, &admin, &i128::MAX);

    let wrapper_id = env.register(WrapperContract, ());
    let wrapper = WrapperContractClient::new(&env, &wrapper_id);
    wrapper.initialize(
        &admin,
        &underlying_id,
        &7,
        &String::from_str(&env, "Wrapped"),
        &String::from_str(&env, "wUND"),
    );

    assert_eq!(
        wrapper.try_initialize(
            &admin,
            &underlying_id,
            &7,
            &String::from_str(&env, "Wrapped 2"),
            &String::from_str(&env, "wUND2"),
        ),
        Err(Ok(WrapperError::AlreadyInitialized))
    );
}

#[test]
fn test_uninitialized_access_panics() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(WrapperContract, ());
    let client = WrapperContractClient::new(&env, &contract_id);

    assert!(client.try_name().is_err());
    assert!(client.try_symbol().is_err());
    assert!(client.try_decimals().is_err());
    assert!(client.try_supply().is_err());
}

#[test]
fn test_initial_supply_is_zero() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, _user, _wrapper_id) = setup(&env);

    assert_eq!(wrapper.supply(), 0);
}

#[test]
fn test_version() {
    let env = Env::default();
    let contract_id = env.register(WrapperContract, ());
    let client = WrapperContractClient::new(&env, &contract_id);

    assert_eq!(client.version(), String::from_str(&env, "1.0.0"));
}

#[test]
fn test_wrap_increases_supply_and_balance() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user) = setup_and_fund(&env);

    wrapper.wrap(&user, &5_000_000);

    assert_eq!(wrapper.balance(&user), 5_000_000);
    assert_eq!(wrapper.supply(), 5_000_000);
}

#[test]
fn test_unwrap_decreases_supply_and_balance() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, _admin, user) = setup_and_fund(&env);

    wrapper.wrap(&user, &5_000_000);

    assert_eq!(wrapper.balance(&user), 5_000_000);
    assert_eq!(wrapper.supply(), 5_000_000);

    wrapper.unwrap(&user, &2_000_000);

    assert_eq!(wrapper.balance(&user), 3_000_000);
    assert_eq!(wrapper.supply(), 3_000_000);
    assert_eq!(underlying.balance(&user), 7_000_000);
}

#[test]
fn test_wrap_zero_amount_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user) = setup_and_fund(&env);

    assert_eq!(
        wrapper.try_wrap(&user, &0),
        Err(Ok(WrapperError::InvalidAmount))
    );
}

#[test]
fn test_unwrap_zero_amount_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user) = setup_and_fund(&env);

    assert_eq!(
        wrapper.try_unwrap(&user, &0),
        Err(Ok(WrapperError::InvalidAmount))
    );
}

#[test]
fn test_unwrap_insufficient_balance_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user) = setup_and_fund(&env);

    assert_eq!(
        wrapper.try_unwrap(&user, &100),
        Err(Ok(WrapperError::InsufficientBalance))
    );
}

#[test]
fn test_transfer() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user_a) = setup_and_fund(&env);
    let user_b = Address::generate(&env);

    wrapper.wrap(&user_a, &1_000_000);
    wrapper.transfer(&user_a, &user_b, &300_000);

    assert_eq!(wrapper.balance(&user_a), 700_000);
    assert_eq!(wrapper.balance(&user_b), 300_000);
    assert_eq!(wrapper.supply(), 1_000_000);
}

#[test]
fn test_approve_and_transfer_from() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user_a) = setup_and_fund(&env);
    let user_b = Address::generate(&env);
    let spender = Address::generate(&env);

    wrapper.wrap(&user_a, &1_000_000);

    wrapper.approve(&user_a, &spender, &500_000, &u32::MAX);
    assert_eq!(wrapper.allowance(&user_a, &spender), 500_000);

    wrapper.transfer_from(&spender, &user_a, &user_b, &200_000);
    assert_eq!(wrapper.balance(&user_a), 800_000);
    assert_eq!(wrapper.balance(&user_b), 200_000);
    assert_eq!(wrapper.allowance(&user_a, &spender), 300_000);
}

#[test]
fn test_transfer_insufficient_balance_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user_a) = setup_and_fund(&env);
    let user_b = Address::generate(&env);

    assert_eq!(
        wrapper.try_transfer(&user_a, &user_b, &100),
        Err(Ok(WrapperError::InsufficientBalance.into()))
    );
}

#[test]
fn test_transfer_zero_amount_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user_a) = setup_and_fund(&env);
    let user_b = Address::generate(&env);

    assert_eq!(
        wrapper.try_transfer(&user_a, &user_b, &0),
        Err(Ok(WrapperError::InvalidAmount.into()))
    );
}

#[test]
fn test_burn() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user) = setup_and_fund(&env);

    wrapper.wrap(&user, &1_000_000);
    wrapper.burn(&user, &300_000);

    assert_eq!(wrapper.balance(&user), 700_000);
    assert_eq!(wrapper.supply(), 700_000);
}

#[test]
fn test_burn_insufficient_balance_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user) = setup_and_fund(&env);

    assert_eq!(
        wrapper.try_burn(&user, &100),
        Err(Ok(WrapperError::InsufficientBalance.into()))
    );
}

#[test]
fn test_burn_from() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user_a) = setup_and_fund(&env);
    let spender = Address::generate(&env);

    wrapper.wrap(&user_a, &1_000_000);

    wrapper.approve(&user_a, &spender, &500_000, &u32::MAX);
    wrapper.burn_from(&spender, &user_a, &200_000);

    assert_eq!(wrapper.balance(&user_a), 800_000);
    assert_eq!(wrapper.supply(), 800_000);
    assert_eq!(wrapper.allowance(&user_a, &spender), 300_000);
}

#[test]
fn test_pause_and_unpause() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user) = setup_and_fund(&env);

    wrapper.wrap(&user, &1_000_000);

    wrapper.pause();

    assert_eq!(
        wrapper.try_transfer(&user, &Address::generate(&env), &100),
        Err(Ok(WrapperError::ContractPaused.into()))
    );

    wrapper.unpause();

    let recipient = Address::generate(&env);
    wrapper.transfer(&user, &recipient, &100);
    assert_eq!(wrapper.balance(&recipient), 100);
}

#[test]
fn test_underlying_token() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, _admin, _user, _wrapper_id) = setup(&env);

    assert_eq!(wrapper.underlying_token(), underlying.address);
}

#[test]
fn test_decimal_scaling_up() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let user = Address::generate(&env);

    let underlying_id = env.register(BcForgeToken, ());
    let underlying = BcForgeTokenClient::new(&env, &underlying_id);
    underlying.initialize(
        &admin,
        &3,
        &String::from_str(&env, "Low Decimals"),
        &String::from_str(&env, "LOW"),
    );
    underlying.set_minter_allowance(&admin, &admin, &i128::MAX);

    let wrapper_id = env.register(WrapperContract, ());
    let wrapper = WrapperContractClient::new(&env, &wrapper_id);
    wrapper.initialize(
        &admin,
        &underlying_id,
        &7,
        &String::from_str(&env, "Wrapped Low"),
        &String::from_str(&env, "wLOW"),
    );

    assert_eq!(underlying.decimals(), 3);
    assert_eq!(wrapper.decimals(), 7);

    // Mint underlying tokens to user
    underlying.mint(&admin, &user, &10_000);

    // Approve wrapper to spend on behalf of user
    underlying.approve(&user, &wrapper_id, &10_000, &u32::MAX);

    wrapper.wrap(&user, &1_000);

    assert_eq!(wrapper.balance(&user), 10_000_000);

    wrapper.unwrap(&user, &5_000_000);

    assert_eq!(underlying.balance(&user), 9500);
    assert_eq!(wrapper.balance(&user), 5_000_000);
}

#[test]
fn test_wrap_negative_amount_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user) = setup_and_fund(&env);

    assert_eq!(
        wrapper.try_wrap(&user, &-1),
        Err(Ok(WrapperError::InvalidAmount))
    );
}

#[test]
fn test_approve_negative_amount_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user) = setup_and_fund(&env);
    let spender = Address::generate(&env);

    assert_eq!(
        wrapper.try_approve(&user, &spender, &-1, &u32::MAX),
        Err(Ok(WrapperError::InvalidAmount.into()))
    );
}

#[test]
fn test_distribute_rewards_increases_assets_without_increasing_shares() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, admin, user) = setup_and_fund(&env);
    let wrapper_id = wrapper.address.clone();
    let rewarder = Address::generate(&env);

    // Fund rewarder with underlying tokens and approve wrapper
    underlying.mint(&admin, &rewarder, &5_000_000);
    underlying.approve(&rewarder, &wrapper_id, &5_000_000, &u32::MAX);

    // User wraps 2,000,000 underlying tokens
    wrapper.wrap(&user, &2_000_000);
    let initial_supply = wrapper.supply();
    let initial_assets = wrapper.total_assets();

    assert_eq!(initial_supply, 2_000_000);
    assert_eq!(initial_assets, 2_000_000);

    // Rewarder distributes 1,000,000 underlying tokens as capital reward
    wrapper.distribute_rewards(&rewarder, &1_000_000);

    // Verify token balance (assets) increased by 1,000,000 while share supply is unchanged
    assert_eq!(wrapper.supply(), initial_supply);
    assert_eq!(wrapper.total_assets(), initial_assets + 1_000_000);
}

#[test]
fn test_distribute_rewards_invalid_amount_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user) = setup_and_fund(&env);

    assert_eq!(
        wrapper.try_distribute_rewards(&user, &0),
        Err(Ok(WrapperError::InvalidAmount))
    );
    assert_eq!(
        wrapper.try_distribute_rewards(&user, &-500),
        Err(Ok(WrapperError::InvalidAmount))
    );
}

#[test]
fn test_distribute_rewards_uninitialized_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(WrapperContract, ());
    let client = WrapperContractClient::new(&env, &contract_id);
    let user = Address::generate(&env);

    assert_eq!(
        client.try_distribute_rewards(&user, &1_000),
        Err(Ok(WrapperError::NotInitialized))
    );
}

#[test]
fn test_distribute_rewards_when_paused_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, admin, _user) = setup_and_fund(&env);
    let wrapper_id = wrapper.address.clone();
    let rewarder = Address::generate(&env);

    underlying.mint(&admin, &rewarder, &1_000_000);
    underlying.approve(&rewarder, &wrapper_id, &1_000_000, &u32::MAX);

    wrapper.pause();

    assert_eq!(
        wrapper.try_distribute_rewards(&rewarder, &1_000_000),
        Err(Ok(WrapperError::ContractPaused))
    );
}

#[test]
fn test_set_and_get_vault_state_success() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, admin, _user) = setup_and_fund(&env);
    let fee_receiver = Address::generate(&env);

    // Initial query before configuration returns VaultStateNotSet
    assert_eq!(
        wrapper.try_get_vault_state(),
        Err(Ok(WrapperError::VaultStateNotSet))
    );

    let state = VaultState {
        fee_rate_bps: 250, // 2.5%
        fee_receiver: fee_receiver.clone(),
        min_deposit: 10_000,
        max_deposit: 50_000_000,
        exchange_rate: 10_000_000, // 1.0 (7 decimals)
        accumulated_fees: 0,
        last_update_timestamp: 1000,
    };

    wrapper.set_vault_state(&admin, &state);

    let fetched = wrapper.get_vault_state();
    assert_eq!(fetched, state);
    assert_eq!(fetched.fee_rate_bps, 250);
    assert_eq!(fetched.fee_receiver, fee_receiver);
    assert_eq!(fetched.min_deposit, 10_000);
    assert_eq!(fetched.max_deposit, 50_000_000);
    assert_eq!(fetched.exchange_rate, 10_000_000);
    assert_eq!(fetched.accumulated_fees, 0);
    assert_eq!(fetched.last_update_timestamp, 1000);
}

#[test]
fn test_set_vault_state_unauthorized_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user, _wrapper_id) = setup(&env);
    let fee_receiver = Address::generate(&env);

    let state = VaultState {
        fee_rate_bps: 100,
        fee_receiver,
        min_deposit: 0,
        max_deposit: 1_000_000,
        exchange_rate: 10_000_000,
        accumulated_fees: 0,
        last_update_timestamp: 100,
    };

    // Caller is not admin and not authorized
    let res = wrapper.try_set_vault_state(&user, &state);
    assert!(res.is_err());
}

#[test]
fn test_set_vault_state_invalid_fee_rate_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, admin, _user) = setup_and_fund(&env);
    let fee_receiver = Address::generate(&env);

    let invalid_state = VaultState {
        fee_rate_bps: 10_001, // Exceeds 100% (10,000 bps)
        fee_receiver,
        min_deposit: 100,
        max_deposit: 1_000_000,
        exchange_rate: 10_000_000,
        accumulated_fees: 0,
        last_update_timestamp: 500,
    };

    assert_eq!(
        wrapper.try_set_vault_state(&admin, &invalid_state),
        Err(Ok(WrapperError::InvalidVaultState))
    );
}

#[test]
fn test_set_vault_state_invalid_limits_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, admin, _user) = setup_and_fund(&env);
    let fee_receiver = Address::generate(&env);

    // Negative min_deposit
    let negative_min = VaultState {
        fee_rate_bps: 100,
        fee_receiver: fee_receiver.clone(),
        min_deposit: -1,
        max_deposit: 1_000_000,
        exchange_rate: 10_000_000,
        accumulated_fees: 0,
        last_update_timestamp: 100,
    };
    assert_eq!(
        wrapper.try_set_vault_state(&admin, &negative_min),
        Err(Ok(WrapperError::InvalidVaultState))
    );

    // max_deposit < min_deposit
    let inverted_limits = VaultState {
        fee_rate_bps: 100,
        fee_receiver,
        min_deposit: 1000,
        max_deposit: 500,
        exchange_rate: 10_000_000,
        accumulated_fees: 0,
        last_update_timestamp: 100,
    };
    assert_eq!(
        wrapper.try_set_vault_state(&admin, &inverted_limits),
        Err(Ok(WrapperError::InvalidVaultState))
    );
}

#[test]
fn test_set_vault_state_invalid_exchange_rate_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, admin, _user) = setup_and_fund(&env);
    let fee_receiver = Address::generate(&env);

    // Zero exchange rate
    let zero_rate = VaultState {
        fee_rate_bps: 100,
        fee_receiver: fee_receiver.clone(),
        min_deposit: 0,
        max_deposit: 1_000_000,
        exchange_rate: 0,
        accumulated_fees: 0,
        last_update_timestamp: 100,
    };
    assert_eq!(
        wrapper.try_set_vault_state(&admin, &zero_rate),
        Err(Ok(WrapperError::InvalidVaultState))
    );

    // Negative exchange rate
    let negative_rate = VaultState {
        fee_rate_bps: 100,
        fee_receiver,
        min_deposit: 0,
        max_deposit: 1_000_000,
        exchange_rate: -10_000_000,
        accumulated_fees: 0,
        last_update_timestamp: 100,
    };
    assert_eq!(
        wrapper.try_set_vault_state(&admin, &negative_rate),
        Err(Ok(WrapperError::InvalidVaultState))
    );
}

#[test]
fn test_set_vault_state_invalid_accumulated_fees_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, admin, _user) = setup_and_fund(&env);
    let fee_receiver = Address::generate(&env);

    let negative_fees = VaultState {
        fee_rate_bps: 100,
        fee_receiver,
        min_deposit: 0,
        max_deposit: 1_000_000,
        exchange_rate: 10_000_000,
        accumulated_fees: -50,
        last_update_timestamp: 100,
    };
    assert_eq!(
        wrapper.try_set_vault_state(&admin, &negative_fees),
        Err(Ok(WrapperError::InvalidVaultState))
    );
}

#[test]
fn test_vault_state_uninitialized_contract_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(WrapperContract, ());
    let client = WrapperContractClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let fee_receiver = Address::generate(&env);

    let state = VaultState {
        fee_rate_bps: 100,
        fee_receiver,
        min_deposit: 0,
        max_deposit: 1_000_000,
        exchange_rate: 10_000_000,
        accumulated_fees: 0,
        last_update_timestamp: 100,
    };

    assert_eq!(
        client.try_get_vault_state(),
        Err(Ok(WrapperError::NotInitialized))
    );
    assert_eq!(
        client.try_set_vault_state(&admin, &state),
        Err(Ok(WrapperError::NotInitialized))
    );
}

#[test]
fn test_vault_state_storage_isolation_and_updates() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, admin, user) = setup_and_fund(&env);
    let fee_receiver = Address::generate(&env);

    // User wraps 1,000,000 tokens
    wrapper.wrap(&user, &1_000_000);
    assert_eq!(wrapper.supply(), 1_000_000);
    assert_eq!(wrapper.balance(&user), 1_000_000);

    // Configure VaultState
    let initial_state = VaultState {
        fee_rate_bps: 500, // 5%
        fee_receiver: fee_receiver.clone(),
        min_deposit: 1000,
        max_deposit: 10_000_000,
        exchange_rate: 10_000_000,
        accumulated_fees: 0,
        last_update_timestamp: 100,
    };
    wrapper.set_vault_state(&admin, &initial_state);

    // Verify token state is intact
    assert_eq!(wrapper.supply(), 1_000_000);
    assert_eq!(wrapper.balance(&user), 1_000_000);
    assert_eq!(wrapper.total_assets(), 1_000_000);
    assert_eq!(wrapper.underlying_token(), underlying.address);

    // Update VaultState with accrued fees and updated exchange rate
    let updated_state = VaultState {
        fee_rate_bps: 500,
        fee_receiver: fee_receiver.clone(),
        min_deposit: 1000,
        max_deposit: 10_000_000,
        exchange_rate: 11_500_000, // 1.15
        accumulated_fees: 50_000,
        last_update_timestamp: 200,
    };
    wrapper.set_vault_state(&admin, &updated_state);

    assert_eq!(wrapper.get_vault_state(), updated_state);
    assert_eq!(wrapper.supply(), 1_000_000);
    assert_eq!(wrapper.balance(&user), 1_000_000);
}

#[test]
fn test_deposit_rounds_shares_down_with_exchange_rate() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, admin, user) = setup_and_fund(&env);
    let fee_receiver = Address::generate(&env);

    // Set exchange rate to 1.5 (15_000_000 in fixed-point)
    // 1 share = 1.5 underlying assets
    let vault_state = VaultState {
        fee_rate_bps: 100,
        fee_receiver,
        min_deposit: 0,
        max_deposit: 100_000_000,
        exchange_rate: 15_000_000,
        accumulated_fees: 0,
        last_update_timestamp: 100,
    };
    wrapper.set_vault_state(&admin, &vault_state);

    // Deposit 100 assets:
    // Expected shares: floor(100 * 10_000_000 / 15_000_000) = floor(66.6666...) = 66
    let preview_shares = wrapper.preview_deposit(&100);
    assert_eq!(preview_shares, 66);
    assert_eq!(wrapper.convert_to_shares(&100), 66);

    // Fund user and wrap 100
    underlying.mint(&admin, &user, &100);
    wrapper.wrap(&user, &100);

    // Verified user receives exactly 66 shares, leaving fractional 0.666... in vault
    assert_eq!(wrapper.balance(&user), 66);
    assert_eq!(wrapper.supply(), 66);
}

#[test]
fn test_withdraw_rounds_tokens_down_with_exchange_rate() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, admin, user) = setup_and_fund(&env);
    let fee_receiver = Address::generate(&env);

    // Set exchange rate to 1.3333333 (13_333_333)
    let vault_state = VaultState {
        fee_rate_bps: 100,
        fee_receiver,
        min_deposit: 0,
        max_deposit: 100_000_000,
        exchange_rate: 13_333_333,
        accumulated_fees: 0,
        last_update_timestamp: 100,
    };
    wrapper.set_vault_state(&admin, &vault_state);

    // 10 shares:
    // Expected assets: floor(10 * 13_333_333 / 10_000_000) = floor(13.333333) = 13
    let preview_assets = wrapper.preview_withdraw(&10);
    assert_eq!(preview_assets, 13);
    assert_eq!(wrapper.convert_to_assets(&10), 13);

    // User gets 100 shares directly and unwraps 10 shares
    // Wrap at exchange rate 1.3333333: deposit 134 assets -> floor(134 * 10^7 / 13_333_333) = 100 shares
    underlying.mint(&admin, &user, &1000);
    wrapper.wrap(&user, &134);
    assert_eq!(wrapper.balance(&user), 100);

    let balance_before = underlying.balance(&user);
    wrapper.unwrap(&user, &10);

    let balance_after = underlying.balance(&user);
    assert_eq!(balance_after - balance_before, 13);
    assert_eq!(wrapper.balance(&user), 90);
}

#[test]
fn test_sub_unit_deposit_rounding_to_zero_rejected() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, admin, user) = setup_and_fund(&env);
    let fee_receiver = Address::generate(&env);

    // Set high exchange rate: 1 share = 10 underlying assets (exchange_rate = 100_000_000)
    let vault_state = VaultState {
        fee_rate_bps: 100,
        fee_receiver,
        min_deposit: 0,
        max_deposit: 100_000_000,
        exchange_rate: 100_000_000,
        accumulated_fees: 0,
        last_update_timestamp: 100,
    };
    wrapper.set_vault_state(&admin, &vault_state);

    // 5 assets -> floor(5 * 10^7 / 10^8) = 0 shares
    assert_eq!(wrapper.convert_to_shares(&5), 0);
    assert_eq!(wrapper.preview_deposit(&5), 0);

    // Attempting to wrap 5 assets fails because shares round down to 0 (no free 0-share deposit)
    underlying.mint(&admin, &user, &5);
    assert_eq!(
        wrapper.try_wrap(&user, &5),
        Err(Ok(WrapperError::InvalidAmount))
    );
}

#[test]
fn test_decimal_downscaling_rounds_shares_down() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let user = Address::generate(&env);

    // Underlying token has 9 decimals
    let underlying_id = env.register(BcForgeToken, ());
    let underlying = BcForgeTokenClient::new(&env, &underlying_id);
    underlying.initialize(
        &admin,
        &9,
        &String::from_str(&env, "High Precision Token"),
        &String::from_str(&env, "HPT"),
    );
    underlying.set_minter_allowance(&admin, &admin, &i128::MAX);

    // Wrapper vault has 7 decimals
    let wrapper_id = env.register(WrapperContract, ());
    let wrapper = WrapperContractClient::new(&env, &wrapper_id);
    wrapper.initialize(
        &admin,
        &underlying_id,
        &7,
        &String::from_str(&env, "Vault High Precision"),
        &String::from_str(&env, "vHPT"),
    );

    underlying.mint(&admin, &user, &10_000_000_000);
    underlying.approve(&user, &wrapper_id, &10_000_000_000, &u32::MAX);

    // Deposit 199 underlying units (9 decimals) into 7 decimals:
    // Scale factor = 10^(9-7) = 100.
    // 199 / 100 = 1.99 -> rounds down to 1 share (not 2)
    assert_eq!(wrapper.preview_deposit(&199), 1);
    assert_eq!(wrapper.convert_to_shares(&199), 1);

    wrapper.wrap(&user, &199);
    assert_eq!(wrapper.balance(&user), 1);

    // Deposit 99 units (< 100) -> rounds down to 0 -> fails with InvalidAmount
    assert_eq!(
        wrapper.try_wrap(&user, &99),
        Err(Ok(WrapperError::InvalidAmount))
    );
}

#[test]
fn test_sub_unit_withdraw_rounding_to_zero_rejected() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let user = Address::generate(&env);

    // Underlying token has 5 decimals
    let underlying_id = env.register(BcForgeToken, ());
    let underlying = BcForgeTokenClient::new(&env, &underlying_id);
    underlying.initialize(
        &admin,
        &5,
        &String::from_str(&env, "Low Precision Token"),
        &String::from_str(&env, "LPT"),
    );
    underlying.set_minter_allowance(&admin, &admin, &i128::MAX);

    // Wrapper vault has 7 decimals
    let wrapper_id = env.register(WrapperContract, ());
    let wrapper = WrapperContractClient::new(&env, &wrapper_id);
    wrapper.initialize(
        &admin,
        &underlying_id,
        &7,
        &String::from_str(&env, "Vault Low Precision"),
        &String::from_str(&env, "vLPT"),
    );

    // 1 underlying unit (5 decimals) = 100 wrapper shares (7 decimals)
    underlying.mint(&admin, &user, &100);
    underlying.approve(&user, &wrapper_id, &100, &u32::MAX);
    wrapper.wrap(&user, &100);
    assert_eq!(wrapper.balance(&user), 10_000);

    // 50 shares (< 100 shares = 1 underlying unit) rounds down to 0 underlying units:
    assert_eq!(wrapper.convert_to_assets(&50), 0);
    assert_eq!(wrapper.preview_withdraw(&50), 0);

    // Attempting to unwrap 50 shares fails because assets round down to 0 (vault asset protection)
    assert_eq!(
        wrapper.try_unwrap(&user, &50),
        Err(Ok(WrapperError::InvalidAmount))
    );

    // Unwrapping 199 shares rounds down to 1 underlying unit (not 2 units):
    assert_eq!(wrapper.preview_withdraw(&199), 1);
    assert_eq!(wrapper.convert_to_assets(&199), 1);

    let before = underlying.balance(&user);
    wrapper.unwrap(&user, &199);
    let after = underlying.balance(&user);
    assert_eq!(after - before, 1);
}

#[test]
fn test_supply_accumulates_across_multiple_wraps() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user) = setup_and_fund(&env);

    // Mint shares three separate times; supply must accumulate each time.
    wrapper.wrap(&user, &1_000_000);
    wrapper.wrap(&user, &2_000_000);
    wrapper.wrap(&user, &3_000_000);

    assert_eq!(wrapper.balance(&user), 6_000_000);
    assert_eq!(wrapper.supply(), 6_000_000);
}

#[test]
fn test_supply_tracks_mixed_wrap_and_burn_cycles() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user) = setup_and_fund(&env);

    wrapper.wrap(&user, &5_000_000);
    assert_eq!(wrapper.supply(), 5_000_000);

    wrapper.burn(&user, &2_000_000);
    assert_eq!(wrapper.supply(), 3_000_000);

    wrapper.wrap(&user, &1_500_000);
    assert_eq!(wrapper.supply(), 4_500_000);

    wrapper.unwrap(&user, &500_000);
    assert_eq!(wrapper.supply(), 4_000_000);
}

#[test]
fn test_supply_equals_sum_of_balances() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user_a) = setup_and_fund(&env);
    let user_b = Address::generate(&env);

    wrapper.wrap(&user_a, &4_000_000);
    wrapper.transfer(&user_a, &user_b, &1_000_000);
    wrapper.burn(&user_b, &250_000);

    // After mint, transfer, and burn the invariant supply == Î£ balances holds.
    assert_eq!(wrapper.balance(&user_a), 3_000_000);
    assert_eq!(wrapper.balance(&user_b), 750_000);
    assert_eq!(wrapper.supply(), 3_750_000);
    assert_eq!(
        wrapper.balance(&user_a) + wrapper.balance(&user_b),
        wrapper.supply()
    );
}

#[test]
fn test_share_balance_zero_for_address_that_never_wrapped() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, _user) = setup_and_fund(&env);
    let stranger = Address::generate(&env);

    assert_eq!(wrapper.share_balance(&stranger), 0);
}

#[test]
fn test_share_balance_matches_balance_after_wrap() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user) = setup_and_fund(&env);

    wrapper.wrap(&user, &2_500_000);

    assert_eq!(wrapper.share_balance(&user), 2_500_000);
    assert_eq!(wrapper.share_balance(&user), wrapper.balance(&user));
}

#[test]
fn test_share_balance_tracks_transfers_burns_and_unwraps() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user_a) = setup_and_fund(&env);
    let user_b = Address::generate(&env);

    wrapper.wrap(&user_a, &5_000_000);
    assert_eq!(wrapper.share_balance(&user_a), 5_000_000);

    wrapper.transfer(&user_a, &user_b, &1_500_000);
    assert_eq!(wrapper.share_balance(&user_a), 3_500_000);
    assert_eq!(wrapper.share_balance(&user_b), 1_500_000);

    wrapper.burn(&user_b, &500_000);
    assert_eq!(wrapper.share_balance(&user_b), 1_000_000);

    wrapper.unwrap(&user_a, &1_000_000);
    assert_eq!(wrapper.share_balance(&user_a), 2_500_000);
}

#[test]
fn test_share_balance_tracked_independently_per_user() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user_a) = setup_and_fund(&env);
    let user_b = Address::generate(&env);

    wrapper.wrap(&user_a, &1_000_000);

    assert_eq!(wrapper.share_balance(&user_a), 1_000_000);
    assert_eq!(wrapper.share_balance(&user_b), 0);
}

#[test]
fn test_share_price_one_to_one_after_wrap() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user) = setup_and_fund(&env);

    // Wrap at a 1:1 rate: 2,000,000 assets / 2,000,000 shares = price 1.
    wrapper.wrap(&user, &2_000_000);

    assert_eq!(wrapper.total_assets(), 2_000_000);
    assert_eq!(wrapper.supply(), 2_000_000);
    assert_eq!(wrapper.calculate_share_price(), 1);
}

#[test]
fn test_share_price_increases_with_rewards() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, admin, user) = setup_and_fund(&env);
    let wrapper_id = wrapper.address.clone();
    let rewarder = Address::generate(&env);

    underlying.mint(&admin, &rewarder, &5_000_000);
    underlying.approve(&rewarder, &wrapper_id, &5_000_000, &u32::MAX);

    wrapper.wrap(&user, &2_000_000);
    assert_eq!(wrapper.calculate_share_price(), 1);

    // Rewards add assets without minting shares.
    // Price = (4_000_000 + OFFSET) / (2_000_000 + OFFSET)
    //       = 14_000_000 / 12_000_000 = 1, with OFFSET = 10_000_000.
    // The integer price stays 1. The claim on those assets still rises:
    // 2_000_000 * 14_000_000 / 12_000_000 = 2_333_333.
    wrapper.distribute_rewards(&rewarder, &2_000_000);
    assert_eq!(wrapper.total_assets(), 4_000_000);
    assert_eq!(wrapper.supply(), 2_000_000);
    assert_eq!(wrapper.calculate_share_price(), 1);
    assert_eq!(wrapper.calculate_rewards(&2_000_000), 2_333_333);
}

#[test]
fn test_share_price_rounds_down_on_inexact_division() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, admin, user) = setup_and_fund(&env);
    let wrapper_id = wrapper.address.clone();
    let rewarder = Address::generate(&env);

    underlying.mint(&admin, &rewarder, &3_000_000);
    underlying.approve(&rewarder, &wrapper_id, &3_000_000, &u32::MAX);

    wrapper.wrap(&user, &2_000_000);
    wrapper.distribute_rewards(&rewarder, &3_000_000);

    // (5_000_000 + 10_000_000) / (2_000_000 + 10_000_000) = 15_000_000 / 12_000_000
    // = 1.25, which floors to 1.
    assert_eq!(wrapper.calculate_share_price(), 1);
}

#[test]
fn test_share_price_after_partial_unwrap() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user) = setup_and_fund(&env);

    wrapper.wrap(&user, &4_000_000);
    wrapper.unwrap(&user, &1_000_000);

    // Burning shares removes assets 1:1, keeping the price at 1.
    assert_eq!(wrapper.total_assets(), 3_000_000);
    assert_eq!(wrapper.supply(), 3_000_000);
    assert_eq!(wrapper.calculate_share_price(), 1);
}

#[test]
fn test_share_price_zero_shares_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, _user, _wrapper_id) = setup(&env);

    // No shares minted yet -> divide-by-zero is rejected with ZeroShares.
    assert_eq!(
        wrapper.try_calculate_share_price(),
        Err(Ok(WrapperError::ZeroShares))
    );
}

#[test]
fn test_share_price_uninitialized_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(WrapperContract, ());
    let client = WrapperContractClient::new(&env, &contract_id);

    assert_eq!(
        client.try_calculate_share_price(),
        Err(Ok(WrapperError::NotInitialized))
    );
}

#[test]
fn test_calculate_rewards_one_to_one_after_wrap() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user) = setup_and_fund(&env);

    wrapper.wrap(&user, &2_000_000);

    // No yield distributed yet: 1 share is worth 1 underlying token.
    assert_eq!(wrapper.calculate_rewards(&2_000_000), 2_000_000);
    assert_eq!(wrapper.calculate_rewards(&500_000), 500_000);
}

#[test]
fn test_calculate_rewards_reflects_distributed_yield() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, admin, user) = setup_and_fund(&env);
    let wrapper_id = wrapper.address.clone();
    let rewarder = Address::generate(&env);

    underlying.mint(&admin, &rewarder, &1_000_000);
    underlying.approve(&rewarder, &wrapper_id, &1_000_000, &u32::MAX);

    wrapper.wrap(&user, &2_000_000);
    wrapper.distribute_rewards(&rewarder, &1_000_000);

    // assets = 3_000_000, shares = 2_000_000, OFFSET = 10_000_000.
    // 2_000_000 * 13_000_000 / 12_000_000 = 2_166_666
    // 1_000_000 * 13_000_000 / 12_000_000 = 1_083_333
    assert_eq!(wrapper.calculate_rewards(&2_000_000), 2_166_666);
    assert_eq!(wrapper.calculate_rewards(&1_000_000), 1_083_333);
}

#[test]
fn test_calculate_rewards_matches_withdraw_payout_exactly() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, admin, user) = setup_and_fund(&env);
    let wrapper_id = wrapper.address.clone();
    let rewarder = Address::generate(&env);

    underlying.mint(&admin, &rewarder, &1_000_000);
    underlying.approve(&rewarder, &wrapper_id, &1_000_000, &u32::MAX);

    wrapper.wrap(&user, &3_000_000);
    wrapper.distribute_rewards(&rewarder, &1_000_000);

    // The preview must agree with what withdraw() actually pays out for the
    // same share amount, including the rounded-down remainder.
    let previewed = wrapper.calculate_rewards(&2_000_000);
    let tokens_out = wrapper.withdraw(&user, &2_000_000);
    assert_eq!(previewed, tokens_out);
    // 2_000_000 * (4_000_000 + 10_000_000) / (3_000_000 + 10_000_000) = 2_153_846
    assert_eq!(previewed, 2_153_846);
}

#[test]
fn test_calculate_rewards_more_precise_than_share_price_times_shares() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, admin, user) = setup_and_fund(&env);
    let wrapper_id = wrapper.address.clone();
    let rewarder = Address::generate(&env);

    underlying.mint(&admin, &rewarder, &2_000_000);
    underlying.approve(&rewarder, &wrapper_id, &2_000_000, &u32::MAX);

    // Amounts are on the same scale as OFFSET (10^7). A 3-unit pool would be
    // dominated by the virtual offset and would hide the rounding difference.
    // 3_000_000 shares, 5_000_000 assets after yield.
    wrapper.wrap(&user, &3_000_000);
    wrapper.distribute_rewards(&rewarder, &2_000_000);

    // Price floors (5_000_000 + 10_000_000) / (3_000_000 + 10_000_000)
    // = 15_000_000 / 13_000_000 = 1, so price * 2_000_000 shares = 2_000_000.
    assert_eq!(wrapper.calculate_share_price(), 1);
    // The direct formula floors only once:
    // 2_000_000 * 15_000_000 / 13_000_000 = 2_307_692.
    assert_eq!(wrapper.calculate_rewards(&2_000_000), 2_307_692);
}

#[test]
fn test_calculate_rewards_multiple_users_pro_rata() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, admin, _user) = setup_and_fund(&env);
    let wrapper_id = wrapper.address.clone();
    let user_a = Address::generate(&env);
    let user_b = Address::generate(&env);
    let rewarder = Address::generate(&env);

    underlying.mint(&admin, &user_a, &3_000_000);
    underlying.mint(&admin, &user_b, &1_000_000);
    underlying.approve(&user_a, &wrapper_id, &3_000_000, &u32::MAX);
    underlying.approve(&user_b, &wrapper_id, &1_000_000, &u32::MAX);
    underlying.mint(&admin, &rewarder, &1_000_000);
    underlying.approve(&rewarder, &wrapper_id, &1_000_000, &u32::MAX);

    wrapper.wrap(&user_a, &3_000_000);
    wrapper.wrap(&user_b, &1_000_000);
    wrapper.distribute_rewards(&rewarder, &1_000_000);

    // shares: a=3,000,000, b=1,000,000; assets: 5,000,000. OFFSET = 10_000_000.
    // 3_000_000 * 15_000_000 / 14_000_000 = 3_214_285
    // 1_000_000 * 15_000_000 / 14_000_000 = 1_071_428
    assert_eq!(wrapper.calculate_rewards(&3_000_000), 3_214_285);
    assert_eq!(wrapper.calculate_rewards(&1_000_000), 1_071_428);
}

#[test]
fn test_calculate_rewards_zero_shares_queried_returns_zero() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user) = setup_and_fund(&env);

    wrapper.wrap(&user, &1_000_000);

    assert_eq!(wrapper.calculate_rewards(&0), 0);
}

#[test]
fn test_calculate_rewards_negative_shares_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user) = setup_and_fund(&env);

    wrapper.wrap(&user, &1_000_000);

    assert_eq!(
        wrapper.try_calculate_rewards(&-1),
        Err(Ok(WrapperError::InvalidAmount))
    );
}

#[test]
fn test_calculate_rewards_zero_total_shares_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, _user, _wrapper_id) = setup(&env);

    // No shares minted yet -> divide-by-zero is rejected with ZeroShares,
    // regardless of what user_shares is queried with.
    assert_eq!(
        wrapper.try_calculate_rewards(&1_000_000),
        Err(Ok(WrapperError::ZeroShares))
    );
}

#[test]
fn test_calculate_rewards_uninitialized_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(WrapperContract, ());
    let client = WrapperContractClient::new(&env, &contract_id);

    assert_eq!(
        client.try_calculate_rewards(&1_000_000),
        Err(Ok(WrapperError::NotInitialized))
    );
}

#[test]
fn test_decimal_scaling_preserves_large_values_with_u128_intermediates() {
    let amount = i128::MAX / 10;

    assert_eq!(
        WrapperContract::scale_to_wrapper(0, 1, amount),
        Some(amount * 10)
    );
    assert_eq!(
        WrapperContract::scale_to_underlying(1, 0, amount),
        Some(amount * 10)
    );
}

#[test]
fn test_decimal_scaling_reduces_precision_only_at_target_decimals() {
    assert_eq!(
        WrapperContract::scale_to_wrapper(7, 3, 12_345_678),
        Some(1_234)
    );
    assert_eq!(
        WrapperContract::scale_to_underlying(7, 3, 1_234),
        Some(12_340_000)
    );
}

#[test]
fn test_decimal_scaling_rejects_overflow_and_negative_amounts() {
    assert_eq!(WrapperContract::scale_to_wrapper(0, 1, i128::MAX), None);
    assert_eq!(WrapperContract::scale_to_underlying(1, 0, i128::MAX), None);
    assert_eq!(WrapperContract::scale_to_wrapper(7, 3, -1), None);
    assert_eq!(WrapperContract::scale_to_underlying(3, 7, -1), None);
}

#[test]
fn test_pauser_can_unpause_wrapper_as() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, admin, user) = setup_and_fund(&env);
    let pauser = Address::generate(&env);

    wrapper.wrap(&user, &1_000_000);

    // Grant Pauser role to a non-admin address
    env.as_contract(&wrapper.address, || {
        bc_forge_admin::grant_role(&env, &admin, bc_forge_admin::Role::Pauser, &pauser);
    });

    // Pause system
    assert!(wrapper.try_pause_as(&pauser).is_ok());

    assert_eq!(
        wrapper.try_transfer(&user, &Address::generate(&env), &100),
        Err(Ok(WrapperError::ContractPaused.into()))
    );

    // Switch context to Pauser address and unpause system
    assert!(wrapper.try_unpause_as(&pauser).is_ok());

    // Verify state returns to active
    let recipient = Address::generate(&env);
    wrapper.transfer(&user, &recipient, &100);
    assert_eq!(wrapper.balance(&recipient), 100);
}

#[test]
fn test_pending_rewards_starts_at_zero() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, _user, _wrapper_id) = setup(&env);

    assert_eq!(wrapper.pending_rewards(), 0);
}

#[test]
fn test_pending_rewards_syncs_after_distribute_rewards() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, admin, user) = setup_and_fund(&env);
    let wrapper_id = wrapper.address.clone();
    let rewarder = Address::generate(&env);

    underlying.mint(&admin, &rewarder, &1_000_000);
    underlying.approve(&rewarder, &wrapper_id, &1_000_000, &u32::MAX);

    wrapper.wrap(&user, &2_000_000);
    assert_eq!(wrapper.pending_rewards(), 0);

    wrapper.distribute_rewards(&rewarder, &1_000_000);
    assert_eq!(wrapper.pending_rewards(), 1_000_000);
}

#[test]
fn test_pending_rewards_accumulates_across_multiple_distributions() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, admin, user) = setup_and_fund(&env);
    let wrapper_id = wrapper.address.clone();
    let rewarder = Address::generate(&env);

    underlying.mint(&admin, &rewarder, &3_000_000);
    underlying.approve(&rewarder, &wrapper_id, &3_000_000, &u32::MAX);

    wrapper.wrap(&user, &1_000_000);
    wrapper.distribute_rewards(&rewarder, &500_000);
    assert_eq!(wrapper.pending_rewards(), 500_000);

    wrapper.distribute_rewards(&rewarder, &1_500_000);
    assert_eq!(wrapper.pending_rewards(), 2_000_000);
}

#[test]
fn test_pending_rewards_unaffected_by_wrap_unwrap_and_withdraw() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, admin, user) = setup_and_fund(&env);
    let wrapper_id = wrapper.address.clone();
    let rewarder = Address::generate(&env);

    underlying.mint(&admin, &rewarder, &1_000_000);
    underlying.approve(&rewarder, &wrapper_id, &1_000_000, &u32::MAX);

    wrapper.wrap(&user, &2_000_000);
    wrapper.distribute_rewards(&rewarder, &1_000_000);
    assert_eq!(wrapper.pending_rewards(), 1_000_000);

    // Wrapping, unwrapping, and withdrawing move shares/assets but are not
    // themselves reward distributions â€” pending_rewards must not move.
    wrapper.wrap(&user, &500_000);
    assert_eq!(wrapper.pending_rewards(), 1_000_000);

    wrapper.unwrap(&user, &200_000);
    assert_eq!(wrapper.pending_rewards(), 1_000_000);

    wrapper.withdraw(&user, &100_000);
    assert_eq!(wrapper.pending_rewards(), 1_000_000);
}

#[test]
fn test_pending_rewards_not_synced_when_distribute_rewards_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, admin, user) = setup_and_fund(&env);
    let wrapper_id = wrapper.address.clone();
    let rewarder = Address::generate(&env);

    underlying.mint(&admin, &rewarder, &1_000_000);
    underlying.approve(&rewarder, &wrapper_id, &1_000_000, &u32::MAX);
    wrapper.wrap(&user, &1_000_000);

    // A rejected invalid-amount call must not sync pending_rewards.
    assert_eq!(
        wrapper.try_distribute_rewards(&rewarder, &0),
        Err(Ok(WrapperError::InvalidAmount))
    );
    assert_eq!(wrapper.pending_rewards(), 0);

    // Nor must a call rejected for being paused.
    wrapper.pause();
    assert_eq!(
        wrapper.try_distribute_rewards(&rewarder, &1_000_000),
        Err(Ok(WrapperError::ContractPaused))
    );
    assert_eq!(wrapper.pending_rewards(), 0);

    // Confirm the contract is still usable afterward: the reentrancy lock was
    // not left held by either rejected call.
    wrapper.unpause();
    wrapper.distribute_rewards(&rewarder, &1_000_000);
    assert_eq!(wrapper.pending_rewards(), 1_000_000);
}

#[test]
fn test_pending_rewards_uninitialized_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(WrapperContract, ());
    let client = WrapperContractClient::new(&env, &contract_id);

    assert!(client.try_pending_rewards().is_err());
}

#[test]
fn test_withdraw_returns_proportional_tokens_plus_yield() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, admin, user) = setup_and_fund(&env);
    let wrapper_id = wrapper.address.clone();
    let rewarder = Address::generate(&env);

    // Fund the rewarder and approve the wrapper to spend on their behalf
    underlying.mint(&admin, &rewarder, &1_000_000);
    underlying.approve(&rewarder, &wrapper_id, &1_000_000, &u32::MAX);

    // User deposits 2,000,000 underlying tokens
    wrapper.wrap(&user, &2_000_000);
    let user_balance_before = underlying.balance(&user);

    // Rewarder distributes 1,000,000 underlying tokens as yield
    wrapper.distribute_rewards(&rewarder, &1_000_000);
    assert_eq!(wrapper.total_assets(), 3_000_000);

    // Withdraw half the shares.
    // 1_000_000 * (3_000_000 + 10_000_000) / (2_000_000 + 10_000_000) = 1_083_333
    let tokens_out = wrapper.withdraw(&user, &1_000_000);

    assert_eq!(tokens_out, 1_083_333);
    assert_eq!(underlying.balance(&user), user_balance_before + 1_083_333);
    assert_eq!(wrapper.balance(&user), 1_000_000);
    assert_eq!(wrapper.supply(), 1_000_000);
    assert_eq!(wrapper.total_assets(), 1_916_667);
}

#[test]
fn test_withdraw_after_yield_returns_more_than_deposit() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, admin, user) = setup_and_fund(&env);
    let wrapper_id = wrapper.address.clone();
    let rewarder = Address::generate(&env);

    underlying.mint(&admin, &rewarder, &500_000);
    underlying.approve(&rewarder, &wrapper_id, &500_000, &u32::MAX);

    // Deposit 1,000,000 underlying tokens
    wrapper.wrap(&user, &1_000_000);
    let user_balance_before = underlying.balance(&user);

    // Compound 500,000 underlying tokens as yield
    wrapper.distribute_rewards(&rewarder, &500_000);

    // Withdraw everything. OFFSET keeps a slice of the yield in the vault:
    // 1_000_000 * (1_500_000 + 10_000_000) / (1_000_000 + 10_000_000) = 1_045_454
    let tokens_out = wrapper.withdraw(&user, &1_000_000);

    assert_eq!(tokens_out, 1_045_454);
    assert!(tokens_out > 1_000_000);
    assert_eq!(underlying.balance(&user), user_balance_before + 1_045_454);
    assert_eq!(wrapper.supply(), 0);
    assert_eq!(wrapper.total_assets(), 454_546);
}

#[test]
fn test_withdraw_partial_burns_only_requested_shares() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, _admin, user) = setup_and_fund(&env);

    wrapper.wrap(&user, &5_000_000);

    let tokens_out = wrapper.withdraw(&user, &2_000_000);

    assert_eq!(tokens_out, 2_000_000);
    assert_eq!(wrapper.balance(&user), 3_000_000);
    assert_eq!(wrapper.supply(), 3_000_000);
    assert_eq!(wrapper.total_assets(), 3_000_000);
    assert_eq!(underlying.balance(&user), 7_000_000);
}

#[test]
fn test_withdraw_multiple_users_receive_pro_rata_share() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, admin, _user) = setup_and_fund(&env);
    let wrapper_id = wrapper.address.clone();
    let user_a = Address::generate(&env);
    let user_b = Address::generate(&env);
    let rewarder = Address::generate(&env);

    // Fund both users
    underlying.mint(&admin, &user_a, &3_000_000);
    underlying.mint(&admin, &user_b, &1_000_000);
    underlying.approve(&user_a, &wrapper_id, &3_000_000, &u32::MAX);
    underlying.approve(&user_b, &wrapper_id, &1_000_000, &u32::MAX);

    // Rewarder distributes 1,000,000 underlying tokens as yield
    underlying.mint(&admin, &rewarder, &1_000_000);
    underlying.approve(&rewarder, &wrapper_id, &1_000_000, &u32::MAX);

    wrapper.wrap(&user_a, &3_000_000);
    wrapper.wrap(&user_b, &1_000_000);
    wrapper.distribute_rewards(&rewarder, &1_000_000);

    // shares: a=3,000,000, b=1,000,000; assets: 5,000,000, OFFSET = 10_000_000.
    // A is paid 3_000_000 * 15_000_000 / 14_000_000 = 3_214_285.
    // B is then paid against the reduced totals: 1_071_428.
    // The virtual offset retains 714_287 in the vault.
    let tokens_a = wrapper.withdraw(&user_a, &3_000_000);
    assert_eq!(tokens_a, 3_214_285);

    let tokens_b = wrapper.withdraw(&user_b, &1_000_000);
    assert_eq!(tokens_b, 1_071_428);

    assert_eq!(wrapper.supply(), 0);
    assert_eq!(wrapper.total_assets(), 714_287);
}

#[test]
fn test_withdraw_rounds_down_in_favor_of_protocol() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, admin, user) = setup_and_fund(&env);
    let wrapper_id = wrapper.address.clone();
    let rewarder = Address::generate(&env);

    underlying.mint(&admin, &rewarder, &1_000_000);
    underlying.approve(&rewarder, &wrapper_id, &1_000_000, &u32::MAX);

    // shares: 3,000,000; assets: 4,000,000 after reward distribution
    wrapper.wrap(&user, &3_000_000);
    wrapper.distribute_rewards(&rewarder, &1_000_000);

    // Exact payout = 2_000_000 * (4_000_000 + 10_000_000) / (3_000_000 + 10_000_000)
    // = 2_153_846.153..., which must floor to 2_153_846, never up.
    let tokens_out = wrapper.withdraw(&user, &2_000_000);
    assert_eq!(tokens_out, 2_153_846);
}

#[test]
fn test_withdraw_zero_shares_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user) = setup_and_fund(&env);

    assert_eq!(
        wrapper.try_withdraw(&user, &0),
        Err(Ok(WrapperError::InvalidAmount))
    );
}

#[test]
fn test_withdraw_negative_shares_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user) = setup_and_fund(&env);

    assert_eq!(
        wrapper.try_withdraw(&user, &-100),
        Err(Ok(WrapperError::InvalidAmount))
    );
}

#[test]
fn test_withdraw_insufficient_shares_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user) = setup_and_fund(&env);

    wrapper.wrap(&user, &1_000_000);

    assert_eq!(
        wrapper.try_withdraw(&user, &1_000_001),
        Err(Ok(WrapperError::InsufficientBalance))
    );
}

#[test]
fn test_withdraw_when_paused_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user) = setup_and_fund(&env);

    wrapper.wrap(&user, &1_000_000);
    wrapper.pause();

    assert_eq!(
        wrapper.try_withdraw(&user, &100_000),
        Err(Ok(WrapperError::ContractPaused))
    );
}

#[test]
fn test_withdraw_uninitialized_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(WrapperContract, ());
    let client = WrapperContractClient::new(&env, &contract_id);
    let user = Address::generate(&env);

    assert_eq!(
        client.try_withdraw(&user, &1_000),
        Err(Ok(WrapperError::NotInitialized))
    );
}

#[test]
fn test_withdraw_dust_payout_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let user = Address::generate(&env);

    let underlying_id = env.register(BcForgeToken, ());
    let underlying = BcForgeTokenClient::new(&env, &underlying_id);
    underlying.initialize(
        &admin,
        &3,
        &String::from_str(&env, "Low Decimals"),
        &String::from_str(&env, "LOW"),
    );
    underlying.set_minter_allowance(&admin, &admin, &i128::MAX);

    let wrapper_id = env.register(WrapperContract, ());
    let wrapper = WrapperContractClient::new(&env, &wrapper_id);
    wrapper.initialize(
        &admin,
        &underlying_id,
        &7,
        &String::from_str(&env, "Wrapped Low"),
        &String::from_str(&env, "wLOW"),
    );

    underlying.mint(&admin, &user, &10_000);
    underlying.approve(&user, &wrapper_id, &10_000, &u32::MAX);

    // Wrap 1,000 underlying (3 dp) -> 10,000,000 shares (7 dp); assets = 1,000
    wrapper.wrap(&user, &1_000);
    assert_eq!(wrapper.balance(&user), 10_000_000);

    // A single share is worth 1,000 / 10,000,000 = 0.0001 underlying, which
    // rounds down to zero, so the withdrawal must revert.
    assert_eq!(
        wrapper.try_withdraw(&user, &1),
        Err(Ok(WrapperError::InvalidAmount))
    );
}

// â”€â”€â”€ Deposit Time Lockup (#730) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

/// Arbitrary unlock timestamp used across the lockup tests.
const UNLOCK_TIME: u64 = 1_700_100_000;

#[test]
fn test_withdraw_reverts_while_deposit_is_locked() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, admin, user) = setup_and_fund(&env);

    // Admin records the deposit lockup: the deposit unlocks at UNLOCK_TIME.
    wrapper.set_unlock_time(&admin, &user, &UNLOCK_TIME);

    // Well before the unlock time the deposit is still locked.
    let mut ledger_info = env.ledger().get();
    ledger_info.timestamp = UNLOCK_TIME - 100;
    env.ledger().set(ledger_info);
    wrapper.wrap(&user, &1_000_000);

    assert_eq!(
        wrapper.try_withdraw(&user, &100_000),
        Err(Ok(WrapperError::TokensLocked))
    );
}

#[test]
fn test_withdraw_succeeds_after_unlock_time() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, admin, user) = setup_and_fund(&env);

    wrapper.set_unlock_time(&admin, &user, &UNLOCK_TIME);
    let mut ledger_info = env.ledger().get();
    ledger_info.timestamp = UNLOCK_TIME - 100;
    env.ledger().set(ledger_info);
    wrapper.wrap(&user, &1_000_000);

    // Once past the unlock time the deposit may be withdrawn.
    let mut ledger_info = env.ledger().get();
    ledger_info.timestamp = UNLOCK_TIME + 100;
    env.ledger().set(ledger_info);
    let tokens_out = wrapper.withdraw(&user, &1_000_000);

    assert_eq!(tokens_out, 1_000_000);
    assert_eq!(wrapper.balance(&user), 0);
    assert_eq!(underlying.balance(&user), 10_000_000);
}

#[test]
fn test_withdraw_succeeds_at_unlock_time_boundary() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, admin, user) = setup_and_fund(&env);

    wrapper.set_unlock_time(&admin, &user, &UNLOCK_TIME);
    let mut ledger_info = env.ledger().get();
    ledger_info.timestamp = UNLOCK_TIME;
    env.ledger().set(ledger_info);
    wrapper.wrap(&user, &1_000_000);

    // The boundary is inclusive: timestamp == unlock time is allowed.
    assert!(wrapper.try_withdraw(&user, &1_000_000).is_ok());
}

#[test]
fn test_set_unlock_time_requires_admin() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user) = setup_and_fund(&env);
    let impostor = Address::generate(&env);

    assert!(wrapper
        .try_set_unlock_time(&impostor, &user, &UNLOCK_TIME)
        .is_err());
}

#[test]
fn test_get_unlock_time_round_trips() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, admin, user) = setup_and_fund(&env);

    assert_eq!(wrapper.get_unlock_time(&user), None);

    wrapper.set_unlock_time(&admin, &user, &UNLOCK_TIME);
    assert_eq!(wrapper.get_unlock_time(&user), Some(UNLOCK_TIME));
}

#[test]
fn test_clear_unlock_time_removes_lockup() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, admin, user) = setup_and_fund(&env);

    wrapper.set_unlock_time(&admin, &user, &UNLOCK_TIME);
    let mut ledger_info = env.ledger().get();
    ledger_info.timestamp = UNLOCK_TIME - 100;
    env.ledger().set(ledger_info);
    wrapper.wrap(&user, &1_000_000);

    // Admin lifts the lockup before it expires.
    wrapper.clear_unlock_time(&admin, &user);
    assert_eq!(wrapper.get_unlock_time(&user), None);

    assert!(wrapper.try_withdraw(&user, &1_000_000).is_ok());
}

#[test]
fn test_set_unlock_time_uninitialized_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(WrapperContract, ());
    let client = WrapperContractClient::new(&env, &contract_id);
    let user = Address::generate(&env);

    assert_eq!(
        client.try_set_unlock_time(&user, &user, &UNLOCK_TIME),
        Err(Ok(WrapperError::NotInitialized))
    );
}

#[test]
fn test_lockup_is_enforced_per_user() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, admin, _user) = setup_and_fund(&env);
    let wrapper_id = wrapper.address.clone();
    let user_a = Address::generate(&env);
    let user_b = Address::generate(&env);

    underlying.mint(&admin, &user_a, &2_000_000);
    underlying.mint(&admin, &user_b, &2_000_000);
    underlying.approve(&user_a, &wrapper_id, &2_000_000, &u32::MAX);
    underlying.approve(&user_b, &wrapper_id, &2_000_000, &u32::MAX);

    let mut ledger_info = env.ledger().get();
    ledger_info.timestamp = UNLOCK_TIME - 100;
    env.ledger().set(ledger_info);
    wrapper.wrap(&user_a, &1_000_000);
    wrapper.wrap(&user_b, &1_000_000);

    // Only user_a's deposit is time-locked.
    wrapper.set_unlock_time(&admin, &user_a, &UNLOCK_TIME);

    assert_eq!(
        wrapper.try_withdraw(&user_a, &500_000),
        Err(Ok(WrapperError::TokensLocked))
    );
    assert!(wrapper.try_withdraw(&user_b, &500_000).is_ok());
}

// â”€â”€â”€ #720 deposit tests â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

#[test]
fn test_deposit_first_deposit_mints_one_to_one() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user) = setup_and_fund(&env);

    // First deposit: vault is empty, so
    // shares = assets * OFFSET / OFFSET = assets (the offset cancels, 1:1).
    let shares_out = wrapper.deposit(&user, &5_000_000);

    assert_eq!(shares_out, 5_000_000);
    assert_eq!(wrapper.balance(&user), 5_000_000);
    assert_eq!(wrapper.supply(), 5_000_000);
    assert_eq!(wrapper.total_assets(), 5_000_000);
}

#[test]
fn test_donation_before_first_deposit_does_not_steal_depositor_assets() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, admin, user) = setup_and_fund(&env);
    let attacker = Address::generate(&env);

    // A direct transfer into an empty vault mints no shares. Without the
    // virtual offset, that donation is what the first depositor's shares are
    // priced against, and a later withdraw can hand the depositor's assets to
    // whoever captured the inflated rate. OFFSET = 10_000_000 absorbs the
    // donation into virtual shares instead.
    let donation: i128 = 50_000_000;
    underlying.mint(&admin, &attacker, &donation);
    underlying.transfer(&attacker, &wrapper.address, &donation);

    assert_eq!(wrapper.supply(), 0);
    assert_eq!(wrapper.total_assets(), donation);
    assert_eq!(wrapper.balance(&attacker), 0);

    let deposit: i128 = 5_000_000;
    // shares = 5_000_000 * (0 + 10_000_000) / (50_000_000 + 10_000_000) = 833_333
    let shares_out = wrapper.deposit(&user, &deposit);
    assert_eq!(shares_out, 833_333);
    assert_eq!(wrapper.balance(&user), 833_333);

    // Once supply is non-zero the price includes the offset:
    // (55_000_000 + 10_000_000) / (833_333 + 10_000_000) = 6.
    assert_eq!(wrapper.supply(), shares_out);
    assert_eq!(wrapper.total_assets(), donation + deposit);
    assert_eq!(wrapper.calculate_share_price(), 6);
    assert_eq!(wrapper.calculate_rewards(&shares_out), 4_999_998);

    let attacker_underlying = underlying.balance(&attacker);
    let tokens_out = wrapper.withdraw(&user, &shares_out);

    // The depositor is paid their own assets. Floor division leaves 2 units
    // in the vault; the donation is not part of the payout.
    assert_eq!(tokens_out, 4_999_998);
    assert!(tokens_out + 2 >= deposit);

    // The attacker holds no shares, so they cannot withdraw the deposit.
    assert_eq!(underlying.balance(&attacker), attacker_underlying);
    assert_eq!(wrapper.balance(&attacker), 0);
    assert_eq!(
        wrapper.try_withdraw(&attacker, &1),
        Err(Ok(WrapperError::InsufficientBalance))
    );
    assert_eq!(wrapper.supply(), 0);
    assert_eq!(wrapper.total_assets(), donation + 2);
}

#[test]
fn test_deposit_proportional_shares_after_rewards() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, admin, user) = setup_and_fund(&env);
    let wrapper_id = wrapper.address.clone();
    let rewarder = Address::generate(&env);
    let user_b = Address::generate(&env);

    // Seed the vault with 2 M assets / 2 M shares (price = 1).
    wrapper.wrap(&user, &2_000_000);

    // Distribute 2 M as rewards â€” price rises to 2 (4 M assets / 2 M shares).
    underlying.mint(&admin, &rewarder, &2_000_000);
    underlying.approve(&rewarder, &wrapper_id, &2_000_000, &u32::MAX);
    wrapper.distribute_rewards(&rewarder, &2_000_000);

    // Mint user_b some underlying and let them deposit.
    underlying.mint(&admin, &user_b, &4_000_000);
    underlying.approve(&user_b, &wrapper_id, &4_000_000, &u32::MAX);

    // At the offset exchange rate, depositing 4_000_000 assets yields
    // 4_000_000 * (2_000_000 + 10_000_000) / (4_000_000 + 10_000_000) = 3_428_571.
    let shares_out = wrapper.deposit(&user_b, &4_000_000);

    assert_eq!(shares_out, 3_428_571);
    assert_eq!(wrapper.balance(&user_b), 3_428_571);
    assert_eq!(wrapper.supply(), 5_428_571); // 2 M (user) + 3_428_571 (user_b)
    assert_eq!(wrapper.total_assets(), 8_000_000); // 4 M + 4 M
}

#[test]
fn test_deposit_zero_amount_returns_error() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user) = setup_and_fund(&env);

    assert_eq!(
        wrapper.try_deposit(&user, &0),
        Err(Ok(WrapperError::InvalidAmount))
    );
}

#[test]
fn test_deposit_negative_amount_returns_error() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user) = setup_and_fund(&env);

    assert_eq!(
        wrapper.try_deposit(&user, &-1),
        Err(Ok(WrapperError::InvalidAmount))
    );
}

#[test]
fn test_deposit_when_paused_returns_error() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user) = setup_and_fund(&env);

    wrapper.pause();

    assert_eq!(
        wrapper.try_deposit(&user, &1_000_000),
        Err(Ok(WrapperError::ContractPaused))
    );
}

#[test]
fn test_deposit_when_not_initialized_returns_error() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(WrapperContract, ());
    let client = WrapperContractClient::new(&env, &contract_id);
    let user = Address::generate(&env);

    assert_eq!(
        client.try_deposit(&user, &1_000_000),
        Err(Ok(WrapperError::NotInitialized))
    );
}

#[test]
fn test_deposit_accumulates_supply_across_multiple_calls() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, admin, user) = setup_and_fund(&env);
    let wrapper_id = wrapper.address.clone();
    let user_b = Address::generate(&env);

    underlying.mint(&admin, &user_b, &6_000_000);
    underlying.approve(&user_b, &wrapper_id, &6_000_000, &u32::MAX);

    // First deposit (1:1 bootstrap): user deposits 2 M â†’ 2 M shares
    wrapper.deposit(&user, &2_000_000);
    // Second deposit (still 1:1): user_b deposits 6 M â†’ 6 M shares
    wrapper.deposit(&user_b, &6_000_000);

    assert_eq!(wrapper.supply(), 8_000_000);
    assert_eq!(wrapper.balance(&user), 2_000_000);
    assert_eq!(wrapper.balance(&user_b), 6_000_000);
}

// ─── Withdrawal Math Tests (#736) ───────────────────────────────────────────

#[test]
fn test_withdrawal_math_deposit_compound_yield_withdraw_returns_greater_than_initial_deposit() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, admin, user) = setup_and_fund(&env);
    let wrapper_id = wrapper.address.clone();
    let rewarder = Address::generate(&env);

    let initial_deposit = 1_000_000i128;
    let yield_amount = 500_000i128;

    // 1. User deposits initial assets into the vault
    let shares_minted = wrapper.deposit(&user, &initial_deposit);
    assert_eq!(shares_minted, initial_deposit);
    let user_underlying_balance_after_deposit = underlying.balance(&user);

    // 2. Fund rewarder and compound yield into the vault
    underlying.mint(&admin, &rewarder, &yield_amount);
    underlying.approve(&rewarder, &wrapper_id, &yield_amount, &u32::MAX);
    wrapper.distribute_rewards(&rewarder, &yield_amount);

    // Verify vault assets grew while share supply stayed constant
    assert_eq!(wrapper.total_assets(), initial_deposit + yield_amount);
    assert_eq!(wrapper.supply(), shares_minted);

    // 3. Withdraw all shares
    let tokens_returned = wrapper.withdraw(&user, &shares_minted);

    // 4. Assert tokens returned > initial deposit. The virtual offset retains
    // the rest of the yield: 1_000_000 * 11_500_000 / 11_000_000 = 1_045_454.
    assert!(
        tokens_returned > initial_deposit,
        "Expected tokens returned ({}) to be greater than initial deposit ({})",
        tokens_returned,
        initial_deposit
    );
    assert_eq!(tokens_returned, 1_045_454);
    assert_eq!(
        underlying.balance(&user),
        user_underlying_balance_after_deposit + tokens_returned
    );
    assert_eq!(wrapper.supply(), 0);
    assert_eq!(wrapper.total_assets(), 454_546);
}

#[test]
fn test_withdrawal_math_multi_user_pro_rata_payout_with_compounded_yield() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, admin, user_a) = setup_and_fund(&env);
    let wrapper_id = wrapper.address.clone();
    let user_b = Address::generate(&env);
    let rewarder = Address::generate(&env);

    let deposit_a = 2_000_000i128;
    let deposit_b = 4_000_000i128;
    let yield_amount = 3_000_000i128;

    underlying.mint(&admin, &user_b, &deposit_b);
    underlying.approve(&user_b, &wrapper_id, &deposit_b, &u32::MAX);
    underlying.mint(&admin, &rewarder, &yield_amount);
    underlying.approve(&rewarder, &wrapper_id, &yield_amount, &u32::MAX);

    // User A and User B deposit
    let shares_a = wrapper.deposit(&user_a, &deposit_a);
    let shares_b = wrapper.deposit(&user_b, &deposit_b);

    // Compound yield
    wrapper.distribute_rewards(&rewarder, &yield_amount);

    // User A withdraws all shares. OFFSET = 10_000_000, so
    // 2_000_000 * (9_000_000 + 10_000_000) / (6_000_000 + 10_000_000) = 2_375_000.
    let tokens_a = wrapper.withdraw(&user_a, &shares_a);
    assert_eq!(tokens_a, 2_375_000);
    assert!(tokens_a > deposit_a);

    // User B is paid against the reduced totals: 4_750_000.
    let tokens_b = wrapper.withdraw(&user_b, &shares_b);
    assert_eq!(tokens_b, 4_750_000);
    assert!(tokens_b > deposit_b);

    assert_eq!(wrapper.supply(), 0);
    assert_eq!(wrapper.total_assets(), 1_875_000);
}

#[test]
fn test_withdrawal_math_sequential_partial_withdrawals_after_compounding() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, admin, user) = setup_and_fund(&env);
    let wrapper_id = wrapper.address.clone();
    let rewarder = Address::generate(&env);

    let initial_deposit = 10_000_000i128;
    let yield_amount = 5_000_000i128;

    underlying.mint(&admin, &rewarder, &yield_amount);
    underlying.approve(&rewarder, &wrapper_id, &yield_amount, &u32::MAX);

    let total_shares = wrapper.deposit(&user, &initial_deposit);
    wrapper.distribute_rewards(&rewarder, &yield_amount);

    // Partial withdrawal 1: withdraw 25% shares.
    // 2_500_000 * (15_000_000 + 10_000_000) / (10_000_000 + 10_000_000) = 3_125_000.
    let quarter_shares = total_shares / 4;
    let payout_1 = wrapper.withdraw(&user, &quarter_shares);
    assert_eq!(payout_1, 3_125_000);
    assert!(payout_1 > initial_deposit / 4);

    // Partial withdrawal 2: the remaining shares are priced on the reduced totals.
    // 7_500_000 * 21_875_000 / 17_500_000 = 9_375_000.
    let remaining_shares = wrapper.balance(&user);
    let payout_2 = wrapper.withdraw(&user, &remaining_shares);
    assert_eq!(payout_2, 9_375_000);
    assert!(payout_2 > (initial_deposit * 3) / 4);

    // Virtual offset retains 2_500_000 of the 15_000_000 pool.
    assert_eq!(payout_1 + payout_2, 12_500_000);
    assert_eq!(wrapper.supply(), 0);
    assert_eq!(wrapper.total_assets(), 2_500_000);
}

#[test]
fn test_withdrawal_math_reverts_on_zero_or_negative_shares() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user) = setup_and_fund(&env);

    wrapper.deposit(&user, &1_000_000);

    assert_eq!(
        wrapper.try_withdraw(&user, &0),
        Err(Ok(WrapperError::InvalidAmount))
    );
    assert_eq!(
        wrapper.try_withdraw(&user, &-500),
        Err(Ok(WrapperError::InvalidAmount))
    );
}

#[test]
fn test_withdrawal_math_reverts_on_insufficient_shares() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user) = setup_and_fund(&env);

    wrapper.deposit(&user, &1_000_000);

    assert_eq!(
        wrapper.try_withdraw(&user, &1_000_001),
        Err(Ok(WrapperError::InsufficientBalance))
    );
}

// ─── Zero-Balance Deposit Reverts Tests (#737) ───────────────────────────────

#[test]
fn test_zero_balance_deposit_reverts() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user) = setup_and_fund(&env);

    // 0-amount deposit reverts (prevents spam / divide-by-zero).
    assert_eq!(
        wrapper.try_deposit(&user, &0),
        Err(Ok(WrapperError::InvalidAmount))
    );

    // A real deposit so the withdrawal path is exercised with shares held.
    wrapper.deposit(&user, &1_000_000);

    // 0-amount withdrawal must also revert.
    assert_eq!(
        wrapper.try_withdraw(&user, &0),
        Err(Ok(WrapperError::InvalidAmount))
    );

    // The failed calls left vault state untouched.
    assert_eq!(wrapper.supply(), 1_000_000);
    assert_eq!(wrapper.balance(&user), 1_000_000);
}

#[test]
fn test_zero_balance_deposit_reverts_before_any_shares() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user) = setup_and_fund(&env);

    // A 0-amount deposit on an empty vault must revert instead of minting
    // shares at a 1:1 bootstrap rate (divide-by-zero / spam protection).
    assert_eq!(
        wrapper.try_deposit(&user, &0),
        Err(Ok(WrapperError::InvalidAmount))
    );
    assert_eq!(wrapper.supply(), 0);
    assert_eq!(wrapper.balance(&user), 0);
}

// ─── Reward Distribution Rounding Tests (#738) ───────────────────────────────

#[test]
fn test_reward_distribution_rounding_prime_deposits_never_insolvent() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, admin, _user) = setup_and_fund(&env);
    let wrapper_id = wrapper.address.clone();
    let rewarder = Address::generate(&env);

    let user_a = Address::generate(&env);
    let user_b = Address::generate(&env);
    let user_c = Address::generate(&env);

    // Prime-number deposits: 97, 101, 103.
    let deposit_a: i128 = 97;
    let deposit_b: i128 = 101;
    let deposit_c: i128 = 103;

    underlying.mint(&admin, &user_a, &deposit_a);
    underlying.mint(&admin, &user_b, &deposit_b);
    underlying.mint(&admin, &user_c, &deposit_c);
    underlying.approve(&user_a, &wrapper_id, &deposit_a, &u32::MAX);
    underlying.approve(&user_b, &wrapper_id, &deposit_b, &u32::MAX);
    underlying.approve(&user_c, &wrapper_id, &deposit_c, &u32::MAX);

    wrapper.deposit(&user_a, &deposit_a);
    wrapper.deposit(&user_b, &deposit_b);
    wrapper.deposit(&user_c, &deposit_c);

    // Reward that does not divide evenly across the share pool.
    let reward: i128 = 10_000;
    underlying.mint(&admin, &rewarder, &reward);
    underlying.approve(&rewarder, &wrapper_id, &reward, &u32::MAX);
    wrapper.distribute_rewards(&rewarder, &reward);

    let total_deposits = deposit_a + deposit_b + deposit_c;
    assert_eq!(wrapper.total_assets(), total_deposits + reward);

    // Each payout is at most the user's pro-rata entitlement, including the
    // virtual offset. Rounding is always down, so the vault is never insolvent.
    let offset = crate::math::VIRTUAL_OFFSET;
    let shares_a = wrapper.balance(&user_a);
    let entitlement_a = shares_a * (wrapper.total_assets() + offset) / (wrapper.supply() + offset);
    let payout_a = wrapper.withdraw(&user_a, &shares_a);
    assert!(payout_a <= entitlement_a);

    let shares_b = wrapper.balance(&user_b);
    let entitlement_b = shares_b * (wrapper.total_assets() + offset) / (wrapper.supply() + offset);
    let payout_b = wrapper.withdraw(&user_b, &shares_b);
    assert!(payout_b <= entitlement_b);

    let shares_c = wrapper.balance(&user_c);
    let entitlement_c = shares_c * (wrapper.total_assets() + offset) / (wrapper.supply() + offset);
    let payout_c = wrapper.withdraw(&user_c, &shares_c);
    assert!(payout_c <= entitlement_c);

    // Conservation: the vault paid out no more than it received; any rounding
    // dust stays in the vault rather than being created out of thin air.
    let total_paid = payout_a + payout_b + payout_c;
    assert!(total_paid <= total_deposits + reward);
    assert_eq!(wrapper.supply(), 0);
    assert_eq!(
        underlying.balance(&wrapper_id),
        total_deposits + reward - total_paid
    );
}

// ─── Lockup Enforcement Tests (#739) ─────────────────────────────────────────

#[test]
fn test_lockup_enforcement_full_deposit_withdraw_cycle() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, admin, user) = setup_and_fund(&env);

    // Admin records the deposit lockup: the deposit unlocks at UNLOCK_TIME.
    wrapper.set_unlock_time(&admin, &user, &UNLOCK_TIME);

    // Deposit while the ledger is well before the unlock time.
    let mut ledger_info = env.ledger().get();
    ledger_info.timestamp = UNLOCK_TIME - 100;
    env.ledger().set(ledger_info);
    wrapper.deposit(&user, &1_000_000);

    // 1. Withdraw immediately (still locked) -> reverts.
    assert_eq!(
        wrapper.try_withdraw(&user, &1_000_000),
        Err(Ok(WrapperError::TokensLocked))
    );

    // 2. Unwrapping is also blocked: the lockup cannot be bypassed via unwrap.
    assert_eq!(
        wrapper.try_unwrap(&user, &1_000_000),
        Err(Ok(WrapperError::TokensLocked))
    );

    // 3. Advance time past the unlock timestamp -> withdrawal succeeds.
    let mut ledger_info = env.ledger().get();
    ledger_info.timestamp = UNLOCK_TIME + 100;
    env.ledger().set(ledger_info);
    let tokens_out = wrapper.withdraw(&user, &1_000_000);
    assert_eq!(tokens_out, 1_000_000);
    assert_eq!(wrapper.balance(&user), 0);
    assert_eq!(underlying.balance(&user), 10_000_000);
}

// ─── rescue_tokens (#921) ────────────────────────────────────────────────────

#[test]
fn test_rescue_tokens_admin_recovers_foreign_token() {
    let env = Env::default();
    env.mock_all_auths();

    let (wrapper, _underlying, admin, _user, _wrapper_id) = setup(&env);

    // A foreign token nobody accounts for gets sent to the vault by mistake.
    let foreign_id = env.register(BcForgeToken, ());
    let foreign = BcForgeTokenClient::new(&env, &foreign_id);
    let foreign_admin = Address::generate(&env);
    foreign.initialize(
        &foreign_admin,
        &7,
        &String::from_str(&env, "Foreign"),
        &String::from_str(&env, "FRG"),
    );
    foreign.set_minter_allowance(&foreign_admin, &foreign_admin, &i128::MAX);
    foreign.mint(&foreign_admin, &wrapper.address, &7_000);

    let recovery = Address::generate(&env);

    // Admin rescues the stranded balance.
    wrapper.rescue_tokens(&admin, &foreign_id, &recovery, &7_000);

    assert_eq!(foreign.balance(&wrapper.address), 0);
    assert_eq!(foreign.balance(&recovery), 7_000);
}

#[test]
fn test_rescue_tokens_rejects_non_admin() {
    let env = Env::default();
    env.mock_all_auths();

    let (wrapper, _underlying, _admin, _user, _wrapper_id) = setup(&env);

    let foreign_id = env.register(BcForgeToken, ());
    let foreign = BcForgeTokenClient::new(&env, &foreign_id);
    let foreign_admin = Address::generate(&env);
    foreign.initialize(
        &foreign_admin,
        &7,
        &String::from_str(&env, "Foreign"),
        &String::from_str(&env, "FRG"),
    );
    foreign.set_minter_allowance(&foreign_admin, &foreign_admin, &i128::MAX);
    foreign.mint(&foreign_admin, &wrapper.address, &7_000);

    let stranger = Address::generate(&env);
    let recovery = Address::generate(&env);

    let result = wrapper.try_rescue_tokens(&stranger, &foreign_id, &recovery, &7_000);
    // The admin-crate UnauthorizedRole trap does not decode into WrapperError,
    // so only the error-ness is asserted here.
    assert!(result.is_err());

    // Nothing moved.
    assert_eq!(foreign.balance(&wrapper.address), 7_000);
    assert_eq!(foreign.balance(&recovery), 0);
}

#[test]
fn test_rescue_tokens_rejects_underlying_asset() {
    let env = Env::default();
    env.mock_all_auths();

    let (wrapper, underlying, admin, user) = setup_and_fund(&env);

    // The user wraps, so the vault now holds accounted underlying assets:
    // exactly the balance total_assets() reports and withdrawals draw from.
    wrapper.wrap(&user, &1_000);
    assert_eq!(wrapper.total_assets(), 1_000);

    let recovery = Address::generate(&env);

    // The underlying asset can never be rescued, even though the vault holds it.
    let result = wrapper.try_rescue_tokens(&admin, &underlying.address, &recovery, &1_000);
    assert_eq!(result, Err(Ok(WrapperError::UnderlyingAssetProtected)));

    // The accounted assets are untouched.
    assert_eq!(wrapper.total_assets(), 1_000);
    assert_eq!(underlying.balance(&wrapper.address), 1_000);
}

#[test]
fn test_rescue_tokens_rejects_wrapper_shares_held_by_wrapper() {
    let env = Env::default();
    env.mock_all_auths();

    let (wrapper, _underlying, admin, user) = setup_and_fund(&env);
    wrapper.wrap(&user, &1_000);
    let supply_before = wrapper.supply();
    wrapper.transfer(&user, &wrapper.address, &400);

    let recovery = Address::generate(&env);
    let result = wrapper.try_rescue_tokens(&admin, &wrapper.address, &recovery, &400);
    assert_eq!(result, Err(Ok(WrapperError::ShareTokenProtected)));

    assert_eq!(wrapper.supply(), supply_before);
    assert_eq!(wrapper.balance(&wrapper.address), 400);
    assert_eq!(wrapper.balance(&recovery), 0);
}

#[test]
fn test_rescue_tokens_rejects_invalid_amount() {
    let env = Env::default();
    env.mock_all_auths();

    let (wrapper, _underlying, admin, _user, _wrapper_id) = setup(&env);

    let foreign_id = env.register(BcForgeToken, ());
    let foreign = BcForgeTokenClient::new(&env, &foreign_id);
    let foreign_admin = Address::generate(&env);
    foreign.initialize(
        &foreign_admin,
        &7,
        &String::from_str(&env, "Foreign"),
        &String::from_str(&env, "FRG"),
    );
    foreign.set_minter_allowance(&foreign_admin, &foreign_admin, &i128::MAX);
    foreign.mint(&foreign_admin, &wrapper.address, &7_000);

    let recovery = Address::generate(&env);

    let result = wrapper.try_rescue_tokens(&admin, &foreign_id, &recovery, &0);
    assert_eq!(result, Err(Ok(WrapperError::InvalidRescueAmount)));

    // More than the vault holds reverts with InsufficientBalance.
    let result = wrapper.try_rescue_tokens(&admin, &foreign_id, &recovery, &8_000);
    assert_eq!(result, Err(Ok(WrapperError::InsufficientBalance)));

    assert_eq!(foreign.balance(&recovery), 0);
}

// ─── Cooldown and Emergency Cap Tests ───────────────────────────────────────

#[test]
fn test_cooldown_off_preserves_immediate_withdrawals() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, _admin, user) = setup_and_fund(&env);

    wrapper.deposit(&user, &1_000_000);
    assert_eq!(wrapper.balance(&user), 1_000_000);

    let tokens_out = wrapper.withdraw(&user, &1_000_000);
    assert_eq!(tokens_out, 1_000_000);
    assert_eq!(wrapper.balance(&user), 0);
    assert_eq!(wrapper.supply(), 0);
    assert_eq!(underlying.balance(&user), 10_000_000);
}

#[test]
fn test_cooldown_on_delays_payout_until_release_ledger() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, admin, user) = setup_and_fund(&env);

    let config = CooldownConfig {
        enabled: true,
        cooldown_ledgers: 10,
        emergency_cap: 0,
        emergency_window_ledgers: 0,
    };
    wrapper.set_cooldown_config(&admin, &config);

    wrapper.deposit(&user, &1_000_000);

    let res = wrapper.withdraw(&user, &1_000_000);
    assert_eq!(res, 0);

    assert_eq!(wrapper.balance(&user), 0);
    assert_eq!(underlying.balance(&user), 9_000_000);

    let queued = wrapper.get_queued_withdrawal(&user).unwrap();
    assert_eq!(queued.amount, 1_000_000);
    assert_eq!(queued.release_ledger, env.ledger().sequence() + 10);

    let claim_early = wrapper.try_claim_withdrawal(&user);
    assert_eq!(claim_early, Err(Ok(WrapperError::CooldownNotMet)));

    env.ledger().set_sequence_number(queued.release_ledger + 1);

    let claimed_tokens = wrapper.claim_withdrawal(&user);
    assert_eq!(claimed_tokens, 1_000_000);
    assert_eq!(underlying.balance(&user), 10_000_000);

    let claim_again = wrapper.try_claim_withdrawal(&user);
    assert_eq!(claim_again, Err(Ok(WrapperError::NoQueuedWithdrawal)));
}

#[test]
fn test_emergency_cap_blocks_excessive_withdrawals_in_window() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, admin, user) = setup_and_fund(&env);

    let config = CooldownConfig {
        enabled: false,
        cooldown_ledgers: 0,
        emergency_cap: 500_000,
        emergency_window_ledgers: 100,
    };
    wrapper.set_cooldown_config(&admin, &config);

    wrapper.deposit(&user, &1_000_000);

    let first = wrapper.withdraw(&user, &400_000);
    assert_eq!(first, 400_000);

    let second = wrapper.try_withdraw(&user, &200_000);
    assert_eq!(second, Err(Ok(WrapperError::EmergencyCapExceeded)));

    env.ledger()
        .set_sequence_number(env.ledger().sequence() + 105);

    let third = wrapper.withdraw(&user, &200_000);
    assert_eq!(third, 200_000);
}
// ─── Slippage-protected deposit / withdrawal (#1468, #1469) ──────────────────

#[test]
fn test_deposit_with_slippage_mints_shares_when_bound_is_met() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, _admin, user) = setup_and_fund(&env);

    // Empty vault: the virtual offset cancels, so 1_000_000 assets mint
    // exactly 1_000_000 shares.
    let shares_out = wrapper.deposit_with_slippage(&user, &1_000_000, &1_000_000);

    assert_eq!(shares_out, 1_000_000);
    assert_eq!(wrapper.balance(&user), 1_000_000);
    assert_eq!(wrapper.supply(), 1_000_000);
    assert_eq!(wrapper.total_assets(), 1_000_000);
    assert_eq!(underlying.balance(&user), 9_000_000);
}

#[test]
fn test_deposit_with_slippage_accepts_lower_bound() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user) = setup_and_fund(&env);

    let shares_out = wrapper.deposit_with_slippage(&user, &1_000_000, &999_999);

    assert_eq!(shares_out, 1_000_000);
    assert_eq!(wrapper.balance(&user), 1_000_000);
}

#[test]
fn test_deposit_with_slippage_reverts_and_rolls_back_when_bound_exceeded() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, _admin, user) = setup_and_fund(&env);
    let underlying_before = underlying.balance(&user);

    assert_eq!(
        wrapper.try_deposit_with_slippage(&user, &1_000_000, &1_000_001),
        Err(Ok(WrapperError::SlippageExceeded))
    );

    // The rejected call must leave no shares minted, no assets moved and no
    // reentrancy lock held.
    assert_eq!(wrapper.balance(&user), 0);
    assert_eq!(wrapper.supply(), 0);
    assert_eq!(wrapper.total_assets(), 0);
    assert_eq!(underlying.balance(&user), underlying_before);

    assert_eq!(
        wrapper.deposit_with_slippage(&user, &1_000_000, &0),
        1_000_000
    );
}

#[test]
fn test_deposit_with_slippage_propagates_underlying_deposit_errors() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user) = setup_and_fund(&env);

    assert_eq!(
        wrapper.try_deposit_with_slippage(&user, &0, &0),
        Err(Ok(WrapperError::InvalidAmount))
    );
    assert_eq!(
        wrapper.try_deposit_with_slippage(&user, &-1, &0),
        Err(Ok(WrapperError::InvalidAmount))
    );

    wrapper.pause();
    assert_eq!(
        wrapper.try_deposit_with_slippage(&user, &1_000_000, &0),
        Err(Ok(WrapperError::ContractPaused))
    );
}

#[test]
fn test_withdraw_with_slippage_returns_assets_when_bound_is_met() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, _admin, user) = setup_and_fund(&env);

    wrapper.deposit(&user, &1_000_000);
    let underlying_before = underlying.balance(&user);

    let assets_out = wrapper.withdraw_with_slippage(&user, &400_000, &400_000);

    assert_eq!(assets_out, 400_000);
    assert_eq!(underlying.balance(&user), underlying_before + 400_000);
    assert_eq!(wrapper.balance(&user), 600_000);
    assert_eq!(wrapper.supply(), 600_000);
    assert_eq!(wrapper.total_assets(), 600_000);
}

#[test]
fn test_withdraw_with_slippage_accepts_lower_bound() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user) = setup_and_fund(&env);

    wrapper.deposit(&user, &1_000_000);

    let assets_out = wrapper.withdraw_with_slippage(&user, &400_000, &399_999);

    assert_eq!(assets_out, 400_000);
    assert_eq!(wrapper.balance(&user), 600_000);
}

#[test]
fn test_withdraw_with_slippage_reverts_and_rolls_back_when_bound_exceeded() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, _admin, user) = setup_and_fund(&env);

    wrapper.deposit(&user, &1_000_000);
    let underlying_before = underlying.balance(&user);

    assert_eq!(
        wrapper.try_withdraw_with_slippage(&user, &400_000, &400_001),
        Err(Ok(WrapperError::SlippageExceeded))
    );

    // No shares burned and no assets transferred on a rejected withdrawal.
    assert_eq!(wrapper.balance(&user), 1_000_000);
    assert_eq!(wrapper.supply(), 1_000_000);
    assert_eq!(wrapper.total_assets(), 1_000_000);
    assert_eq!(underlying.balance(&user), underlying_before);

    // The lock was released, so a subsequent withdrawal still works.
    assert_eq!(wrapper.withdraw_with_slippage(&user, &400_000, &0), 400_000);
}

#[test]
fn test_withdraw_with_slippage_enforces_bound_at_dynamic_exchange_rate() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, admin, user) = setup_and_fund(&env);
    let wrapper_id = wrapper.address.clone();
    let rewarder = Address::generate(&env);

    underlying.mint(&admin, &rewarder, &1_000_000);
    underlying.approve(&rewarder, &wrapper_id, &1_000_000, &u32::MAX);

    wrapper.deposit(&user, &2_000_000);
    wrapper.distribute_rewards(&rewarder, &1_000_000);

    // 1_000_000 shares are entitled to
    // 1_000_000 * (3_000_000 + 10_000_000) / (2_000_000 + 10_000_000)
    // = 1_083_333 underlying tokens.
    let preview = wrapper.calculate_rewards(&1_000_000);
    assert_eq!(preview, 1_083_333);

    assert_eq!(
        wrapper.try_withdraw_with_slippage(&user, &1_000_000, &(preview + 1)),
        Err(Ok(WrapperError::SlippageExceeded))
    );
    assert_eq!(
        wrapper.withdraw_with_slippage(&user, &1_000_000, &preview),
        preview
    );
}

#[test]
fn test_withdraw_with_slippage_propagates_underlying_withdraw_errors() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user) = setup_and_fund(&env);

    wrapper.deposit(&user, &1_000_000);

    assert_eq!(
        wrapper.try_withdraw_with_slippage(&user, &0, &0),
        Err(Ok(WrapperError::InvalidAmount))
    );
    assert_eq!(
        wrapper.try_withdraw_with_slippage(&user, &-1, &0),
        Err(Ok(WrapperError::InvalidAmount))
    );
    assert_eq!(
        wrapper.try_withdraw_with_slippage(&user, &1_000_001, &0),
        Err(Ok(WrapperError::InsufficientBalance))
    );
}

#[test]
fn test_plain_deposit_and_withdraw_remain_unbounded() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, user) = setup_and_fund(&env);

    // Existing entry points ignore slippage bounds entirely and keep their
    // original behaviour.
    assert_eq!(wrapper.deposit(&user, &1_000_000), 1_000_000);
    assert_eq!(wrapper.withdraw(&user, &500_000), 500_000);
    assert_eq!(wrapper.balance(&user), 500_000);
}

#[test]
fn test_claim_withdrawal_partial_reduces_queued_balance_accurately() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, admin, user) = setup_and_fund(&env);

    let config = CooldownConfig {
        enabled: true,
        cooldown_ledgers: 10,
        emergency_cap: 0,
        emergency_window_ledgers: 0,
    };
    wrapper.set_cooldown_config(&admin, &config);

    wrapper.deposit(&user, &1_000_000);
    assert_eq!(wrapper.withdraw(&user, &1_000_000), 0);

    let queued = wrapper.get_queued_withdrawal(&user).unwrap();
    let release_ledger = queued.release_ledger;
    assert_eq!(queued.shares, 1_000_000);
    assert_eq!(queued.amount, 1_000_000);

    env.ledger().set_sequence_number(release_ledger);

    // First partial claim: 25% of queued shares
    let first = wrapper.claim_withdrawal_partial(&user, &250_000);
    assert_eq!(first, 250_000);
    assert_eq!(underlying.balance(&user), 9_250_000);

    let after_first = wrapper.get_queued_withdrawal(&user).unwrap();
    assert_eq!(after_first.shares, 750_000);
    assert_eq!(after_first.amount, 750_000);
    assert_eq!(after_first.release_ledger, release_ledger);

    // Second partial claim: 500_000 shares
    let second = wrapper.claim_withdrawal_partial(&user, &500_000);
    assert_eq!(second, 500_000);
    assert_eq!(underlying.balance(&user), 9_750_000);

    let after_second = wrapper.get_queued_withdrawal(&user).unwrap();
    assert_eq!(after_second.shares, 250_000);
    assert_eq!(after_second.amount, 250_000);

    // Final partial claim for remaining shares removes the queued entry
    let third = wrapper.claim_withdrawal_partial(&user, &250_000);
    assert_eq!(third, 250_000);
    assert_eq!(underlying.balance(&user), 10_000_000);
    assert!(wrapper.get_queued_withdrawal(&user).is_none());

    // Claiming again after full depletion fails
    assert_eq!(
        wrapper.try_claim_withdrawal_partial(&user, &1),
        Err(Ok(WrapperError::NoQueuedWithdrawal))
    );
}

#[test]
fn test_claim_withdrawal_partial_proportional_with_yield_and_final_full_claim() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, underlying, admin, user) = setup_and_fund(&env);

    let config = CooldownConfig {
        enabled: true,
        cooldown_ledgers: 10,
        emergency_cap: 0,
        emergency_window_ledgers: 0,
    };
    wrapper.set_cooldown_config(&admin, &config);

    wrapper.deposit(&user, &1_000_000);
    wrapper.distribute_rewards(&user, &500_000);

    assert_eq!(wrapper.withdraw(&user, &1_000_000), 0);
    let queued = wrapper.get_queued_withdrawal(&user).unwrap();
    assert_eq!(queued.shares, 1_000_000);
    assert!(queued.amount > 1_000_000);

    env.ledger().set_sequence_number(queued.release_ledger + 1);

    let expected_first = (queued.amount * 400_000) / 1_000_000;
    let first = wrapper.claim_withdrawal_partial(&user, &400_000);
    assert_eq!(first, expected_first);

    let remaining = wrapper.get_queued_withdrawal(&user).unwrap();
    assert_eq!(remaining.shares, 600_000);
    assert_eq!(remaining.amount, queued.amount - expected_first);

    // Finish the remaining queued balance via full claim_withdrawal
    let balance_before_final = underlying.balance(&user);
    let second = wrapper.claim_withdrawal(&user);
    assert_eq!(second, remaining.amount);
    assert_eq!(first + second, queued.amount);
    assert_eq!(underlying.balance(&user), balance_before_final + second);
    assert!(wrapper.get_queued_withdrawal(&user).is_none());
}

#[test]
fn test_claim_withdrawal_partial_validation_and_cooldown_errors() {
    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, admin, user) = setup_and_fund(&env);

    let config = CooldownConfig {
        enabled: true,
        cooldown_ledgers: 10,
        emergency_cap: 0,
        emergency_window_ledgers: 0,
    };
    wrapper.set_cooldown_config(&admin, &config);

    // Non-positive share amounts are rejected
    assert_eq!(
        wrapper.try_claim_withdrawal_partial(&user, &0),
        Err(Ok(WrapperError::InvalidAmount))
    );
    assert_eq!(
        wrapper.try_claim_withdrawal_partial(&user, &-100),
        Err(Ok(WrapperError::InvalidAmount))
    );

    // No queued withdrawal
    assert_eq!(
        wrapper.try_claim_withdrawal_partial(&user, &100),
        Err(Ok(WrapperError::NoQueuedWithdrawal))
    );

    wrapper.deposit(&user, &1_000_000);
    assert_eq!(wrapper.withdraw(&user, &1_000_000), 0);
    let queued = wrapper.get_queued_withdrawal(&user).unwrap();

    // Before cooldown release ledger
    assert_eq!(
        wrapper.try_claim_withdrawal_partial(&user, &500_000),
        Err(Ok(WrapperError::CooldownNotMet))
    );

    // Advance past cooldown release ledger
    env.ledger().set_sequence_number(queued.release_ledger);

    // Exceeding queued shares is rejected without mutating state
    assert_eq!(
        wrapper.try_claim_withdrawal_partial(&user, &1_000_001),
        Err(Ok(WrapperError::InvalidAmount))
    );
    assert_eq!(wrapper.get_queued_withdrawal(&user), Some(queued));

    // Paused contract rejects partial claims
    wrapper.pause();
    assert_eq!(
        wrapper.try_claim_withdrawal_partial(&user, &500_000),
        Err(Ok(WrapperError::ContractPaused))
    );
}

/// Storage footprint / instance TTL diagnostics views (#1325).
#[test]
fn test_wrapper_storage_diagnostics_views() {
    use bc_forge_ttl::{INSTANCE_BUMP_AMOUNT, INSTANCE_LIFETIME_THRESHOLD};

    let env = Env::default();
    env.mock_all_auths();
    let (wrapper, _underlying, _admin, _user, _wrapper_id) = setup(&env);

    let info = wrapper.get_storage_info();
    assert_eq!(info.instance_ttl, wrapper.get_instance_ttl());
    assert_eq!(info.instance_keys, wrapper.get_storage_key_counts());
    assert_eq!(info.instance_ttl, INSTANCE_BUMP_AMOUNT);
    assert_eq!(info.instance_keys, 5);

    let start = env.ledger().sequence();
    env.ledger().set_sequence_number(start + 10);
    assert_eq!(
        wrapper.get_storage_info().instance_ttl,
        INSTANCE_BUMP_AMOUNT - 10
    );

    env.ledger()
        .set_sequence_number(start + INSTANCE_BUMP_AMOUNT - INSTANCE_LIFETIME_THRESHOLD);
    let refreshed = wrapper.get_storage_info();
    assert_eq!(refreshed.instance_keys, 5);
    assert_eq!(refreshed.instance_ttl, INSTANCE_BUMP_AMOUNT);
}
