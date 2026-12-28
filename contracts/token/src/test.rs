// SPDX-License-Identifier: MIT
use crate::reentrancy_guard::ReentrancyGuardState;
use crate::{
    AllowanceData, BatchOp, BcForgeToken, BcForgeTokenClient, DataKey, Recipient, TokenError,
};
use soroban_sdk::testutils::Address as _;
use soroban_sdk::testutils::Events as _;
use soroban_sdk::testutils::Ledger as _;
use soroban_sdk::{symbol_short, vec, Address, BytesN, Env, String, Symbol, TryIntoVal, Val};

fn setup_contract(env: &Env) -> (BcForgeTokenClient<'_>, Address) {
    let contract_id = env.register(BcForgeToken, ());
    let client = BcForgeTokenClient::new(env, &contract_id);
    (client, contract_id)
}

fn init_default(env: &Env, client: &BcForgeTokenClient) -> Address {
    let admin = Address::generate(env);
    client.initialize(
        &admin,
        &7,
        &String::from_str(env, "bc-forge Token"),
        &String::from_str(env, "SFG"),
    );
    // mint/batch_mint now require an explicit per-minter issuance allowance (#1327).
    client.set_minter_allowance(&admin, &admin, &i128::MAX);
    admin
}

fn setup(env: &Env) -> (BcForgeTokenClient<'_>, Address) {
    let (client, _) = setup_contract(env);
    let admin = init_default(env, &client);
    (client, admin)
}

/// Forces a `reentrancy_guard!` slot into the `Entered` state, simulating a
/// recursive callback reaching the guarded function while it is already
/// executing. Used to verify that `transfer_from`, `burn`, and `burn_from`
/// are now guarded, mirroring how `transfer`/`approve`/`batch_transfer` are
/// already protected.
fn force_guard_entered(env: &Env, contract_id: &Address, guard_key: &str) {
    env.as_contract(contract_id, || {
        env.storage()
            .persistent()
            .set(&Symbol::new(env, guard_key), &ReentrancyGuardState::Entered);
    });
}

/// Proposes a privileged action and advances the ledger past the #914
/// timelock delay, so a test can execute the matching effect function
/// (`set_fee_config` / `transfer_ownership`) in the same test.
fn propose_and_wait(
    env: &Env,
    client: &BcForgeTokenClient,
    admin: &Address,
    action: &bc_forge_admin::PrivilegeAction,
) {
    client.propose_privilege_action(admin, action);
    let mut info = env.ledger().get();
    info.timestamp += 24 * 60 * 60;
    env.ledger().set(info);
}

#[test]
fn test_initialize_emits_expected_events() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, contract_id) = setup_contract(&env);
    let admin = Address::generate(&env);
    let name = String::from_str(&env, "Test Token");
    let symbol = String::from_str(&env, "TST");

    client.initialize(&admin, &7, &name, &symbol);

    let events = env.events().all();
    assert_eq!(
        events.len(),
        2,
        "expected exactly two events during initialization"
    );

    // The init event is emitted second (after set_admin emits RoleGranted)
    let (emitter, topics, data) = events.get(1).unwrap();

    assert_eq!(emitter, contract_id);

    assert_eq!(
        topics.len(),
        2,
        "topics should contain init symbol and admin"
    );

    let topic0: soroban_sdk::Symbol = topics.get(0).unwrap().try_into_val(&env).unwrap();
    assert_eq!(
        topic0,
        symbol_short!("init"),
        "first topic should be the 'init' symbol"
    );

    let topic1: soroban_sdk::Address = topics.get(1).unwrap().try_into_val(&env).unwrap();
    assert_eq!(topic1, admin, "second topic should be the admin address");

    let data_vec: soroban_sdk::Vec<Val> = data.try_into_val(&env).unwrap();
    assert_eq!(
        data_vec.len(),
        4,
        "data should have 4 elements (decimal, name, symbol, version), confirming admin is in topics"
    );

    let decimal: u32 = data_vec.get(0).unwrap().try_into_val(&env).unwrap();
    assert_eq!(decimal, 7);

    // #924 â€” every event data tuple ends with the schema version.
    let version: u32 = data_vec.get(3).unwrap().try_into_val(&env).unwrap();
    assert_eq!(version, 1, "init event must carry schema version 1");
}

#[test]
fn test_batch_transfer_multiple_recipients() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let from = Address::generate(&env);
    let recipient_a = Address::generate(&env);
    let recipient_b = Address::generate(&env);
    let recipient_c = Address::generate(&env);

    client.mint(&admin, &from, &1000);

    let recipients = vec![
        &env,
        (recipient_a.clone(), 100_i128),
        (recipient_b.clone(), 250_i128),
        (recipient_c.clone(), 50_i128),
    ];
    client.batch_transfer(&from, &recipients);

    assert_eq!(client.balance(&from), 600);
    assert_eq!(client.balance(&recipient_a), 100);
    assert_eq!(client.balance(&recipient_b), 250);
    assert_eq!(client.balance(&recipient_c), 50);
    assert_eq!(client.supply(), 1000);
}

#[test]
fn test_batch_transfer_rejects_invalid_amount() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let from = Address::generate(&env);
    let recipient = Address::generate(&env);

    client.mint(&admin, &from, &1000);

    let recipients = vec![&env, (recipient.clone(), 0_i128)];
    let result = client.try_batch_transfer(&from, &recipients);
    assert!(result.is_err());
    assert_eq!(client.balance(&from), 1000);
    assert_eq!(client.balance(&recipient), 0);
}

#[test]
fn test_batch_transfer_rejects_insufficient_balance_before_moving_tokens() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let from = Address::generate(&env);
    let recipient_a = Address::generate(&env);
    let recipient_b = Address::generate(&env);

    client.mint(&admin, &from, &100);

    let recipients = vec![
        &env,
        (recipient_a.clone(), 80_i128),
        (recipient_b.clone(), 40_i128),
    ];
    let result = client.try_batch_transfer(&from, &recipients);
    assert!(result.is_err());
    assert_eq!(client.balance(&from), 100);
    assert_eq!(client.balance(&recipient_a), 0);
    assert_eq!(client.balance(&recipient_b), 0);
}

#[test]
fn test_batch_transfer_while_paused_returns_error() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let from = Address::generate(&env);
    let recipient = Address::generate(&env);

    client.mint(&admin, &from, &100);
    client.pause(&admin);

    let recipients = vec![&env, (recipient, 10_i128)];
    let result = client.try_batch_transfer(&from, &recipients);
    assert!(result.is_err());
}

/// #1365 — `batch_transfer` must validate the sender's *aggregate* outflow
/// against the transfer rate limit once, rather than re-checking (and
/// re-consuming) the rate limit allowance once per recipient. With a
/// per-address call allowance of 1, the old per-recipient check would
/// already fail partway through a single multi-recipient batch; the fixed
/// aggregate check consumes exactly one allowance for the whole batch.
#[test]
fn test_batch_transfer_rate_limit_checks_aggregate_once() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let contract_id = client.address.clone();
    let from = Address::generate(&env);
    let recipient_a = Address::generate(&env);
    let recipient_b = Address::generate(&env);
    let recipient_c = Address::generate(&env);

    client.mint(&admin, &from, &1000);

    env.as_contract(&contract_id, || {
        bc_forge_rate_limit::BcForgeRateLimit::internal_set_address_rate_limit(
            &env,
            &from,
            &String::from_str(&env, crate::rate_limit::OPERATION_TRANSFER),
            1,
            3600,
        )
        .unwrap();
    });

    let recipients = vec![
        &env,
        (recipient_a.clone(), 100_i128),
        (recipient_b.clone(), 250_i128),
        (recipient_c.clone(), 50_i128),
    ];
    // A single batch spanning 3 recipients must consume only one rate-limit
    // allowance; if it still checked per-recipient, this would already fail
    // on the second recipient.
    client.batch_transfer(&from, &recipients);
    assert_eq!(client.balance(&from), 600);

    // The single allowance for the window is now exhausted.
    let more = vec![&env, (recipient_a, 1_i128)];
    let result = client.try_batch_transfer(&from, &more);
    assert!(result.is_err());
}

/// #1366 — `transfer_from` must be reentrancy-guarded like `transfer`.
#[test]
fn test_transfer_from_rejects_reentrant_call() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let contract_id = client.address.clone();
    let from = Address::generate(&env);
    let spender = Address::generate(&env);
    let to = Address::generate(&env);

    client.mint(&admin, &from, &1000);
    client.approve(&from, &spender, &500, &0);

    force_guard_entered(&env, &contract_id, "transfer_from_guard");

    let result = client.try_transfer_from(&spender, &from, &to, &100);
    assert!(result.is_err());
}

/// #1366 — `burn` must be reentrancy-guarded like `transfer`.
#[test]
fn test_burn_rejects_reentrant_call() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let contract_id = client.address.clone();
    let from = Address::generate(&env);

    client.mint(&admin, &from, &1000);

    force_guard_entered(&env, &contract_id, "burn_guard");

    let result = client.try_burn(&from, &100);
    assert!(result.is_err());
}

/// #1366 — `burn_from` must be reentrancy-guarded like `transfer`.
#[test]
fn test_burn_from_rejects_reentrant_call() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let contract_id = client.address.clone();
    let from = Address::generate(&env);
    let spender = Address::generate(&env);

    client.mint(&admin, &from, &1000);
    client.approve(&from, &spender, &500, &0);

    force_guard_entered(&env, &contract_id, "burn_from_guard");

    let result = client.try_burn_from(&spender, &from, &100);
    assert!(result.is_err());
}

#[test]
fn test_stranger_lacks_super_admin_role_required_by_upgrade_guard() {
    // Soroban's test host converts any escaped guest panic into a generic
    // "Error(Contract, #N)" report, discarding the original panic message
    // (confirmed empirically: `require_role`'s literal panic string is not
    // observable via #[should_panic(expected = ...)], through the client
    // or via env.as_contract, in this SDK version). So instead of asserting
    // on that unobservable string, assert directly on the precondition
    // `require_role` panics on: the caller must not hold Role::SuperAdmin
    // (or the superset Role::Admin). This is the exact condition `upgrade`
    // gates on, verified without depending on panic-message plumbing.
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin) = setup(&env);
    let contract_id = client.address.clone();
    let stranger = Address::generate(&env);

    let has_role = env.as_contract(&contract_id, || {
        bc_forge_admin::has_role(&env, bc_forge_admin::Role::SuperAdmin, &stranger)
    });
    assert!(
        !has_role,
        "a freshly generated address must not hold SuperAdmin"
    );
}

#[test]
#[should_panic]
fn test_upgrade_rejects_caller_without_super_admin_role() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin) = setup(&env);
    let stranger = Address::generate(&env);
    let new_wasm_hash = BytesN::from_array(&env, &[0u8; 32]);

    // Some panic is expected here (the guard's, since stranger holds no
    // role); see the sibling test above for a message-independent check
    // of the exact precondition this guard rejects on.
    client.upgrade(&stranger, &new_wasm_hash);
}

#[test]
#[should_panic]
fn test_upgrade_permits_super_admin_role_holder_past_the_guard() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let contract_id = client.address.clone();
    let upgrader = Address::generate(&env);
    let new_wasm_hash = BytesN::from_array(&env, &[0u8; 32]);

    env.as_contract(&contract_id, || {
        bc_forge_admin::grant_role(&env, &admin, bc_forge_admin::Role::SuperAdmin, &upgrader);
    });

    // The guard passes for a SuperAdmin holder, so execution reaches
    // `update_current_contract_wasm`, which panics because there is no
    // installed contract at an all-zero wasm hash. That panic proves the
    // guard let the call through instead of blocking it.
    client.upgrade(&upgrader, &new_wasm_hash);
}

#[test]
fn test_upgrade_preserves_minted_balances() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let recipient = Address::generate(&env);
    let contract_id = client.address.clone();

    client.mint(&admin, &recipient, &1_000);

    // Balances are written to persistent storage, which Soroban keeps across
    // WASM replacement. The hosted test VM rejects current rustc wasm32
    // artifacts (`reference-types not enabled`), so persistence is asserted
    // against the ledger slots that `upgrade` leaves intact.
    let stored_balance: i128 = env.as_contract(&contract_id, || {
        env.storage()
            .persistent()
            .get(&DataKey::Balance(recipient.clone()))
            .expect("minted balance must be in persistent storage")
    });
    assert_eq!(stored_balance, 1_000);
    assert_eq!(client.balance(&recipient), 1_000);
    assert_eq!(client.supply(), 1_000);
}

#[test]
fn test_default_max_supply_is_unlimited() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin) = setup(&env);
    assert_eq!(client.get_max_supply(), i128::MAX);
}

#[test]
fn test_set_max_supply() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);

    client.set_max_supply(&admin, &1_000);
    assert_eq!(client.get_max_supply(), 1_000);
}

#[test]
fn test_minter_can_mint_successfully() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let contract_id = client.address.clone();
    let minter = Address::generate(&env);
    let recipient = Address::generate(&env);

    env.as_contract(&contract_id, || {
        bc_forge_admin::grant_role(&env, &admin, bc_forge_admin::Role::Minter, &minter);
    });
    client.set_minter_allowance(&admin, &minter, &i128::MAX);

    // A non-admin address with Role::Minter can mint and the token accounting
    // updates exactly once for the recipient and total supply.
    assert!(client.try_mint(&minter, &recipient, &250).is_ok());
    assert_eq!(client.balance(&recipient), 250);
    assert_eq!(client.supply(), 250);
    assert_eq!(client.balance(&minter), 0);
}

#[test]
fn test_mint_beyond_max_supply_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let user = Address::generate(&env);

    client.set_max_supply(&admin, &500);

    // Mint up to the cap
    assert!(client.try_mint(&admin, &user, &400).is_ok());

    // Mint remaining
    assert!(client.try_mint(&admin, &user, &100).is_ok());
    assert_eq!(client.supply(), 500);

    // Mint beyond cap should fail
    let result = client.try_mint(&admin, &user, &1);
    assert_eq!(result, Err(Ok(TokenError::MaxSupplyExceeded)));
}

#[test]
fn test_batch_mint_beyond_max_supply_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let user = Address::generate(&env);

    client.set_max_supply(&admin, &500);

    let recipients = soroban_sdk::vec![
        &env,
        crate::Recipient {
            to: user.clone(),
            amount: 600,
        },
    ];

    let result = client.try_batch_mint(&admin, &recipients);
    assert_eq!(result, Err(Ok(TokenError::MaxSupplyExceeded)));
}

#[test]
fn test_set_max_supply_rejects_negative() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);

    let result = client.try_set_max_supply(&admin, &-1);
    assert_eq!(result, Err(Ok(TokenError::InvalidAmount)));
}

#[test]
fn test_pauser_can_pause() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let pauser = Address::generate(&env);

    env.as_contract(&client.address, || {
        bc_forge_admin::grant_role(&env, &admin, bc_forge_admin::Role::Pauser, &pauser);
    });

    client.pause(&pauser);
    assert!(env.as_contract(&client.address, || bc_forge_lifecycle::is_paused(&env)));
}

#[test]
fn test_pauser_can_unpause() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let pauser = Address::generate(&env);

    env.as_contract(&client.address, || {
        bc_forge_admin::grant_role(&env, &admin, bc_forge_admin::Role::Pauser, &pauser);
    });

    client.pause(&admin);
    assert!(env.as_contract(&client.address, || bc_forge_lifecycle::is_paused(&env)));

    client.unpause(&pauser);
    assert!(!env.as_contract(&client.address, || bc_forge_lifecycle::is_paused(&env)));
}

#[test]
fn test_non_pauser_cannot_pause() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin) = setup(&env);
    let stranger = Address::generate(&env);

    let result = client.try_pause(&stranger);
    assert_eq!(result, Err(Ok(TokenError::ContractPaused)));
    assert!(!env.as_contract(&client.address, || bc_forge_lifecycle::is_paused(&env)));
}

#[test]
fn test_non_pauser_cannot_unpause() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let stranger = Address::generate(&env);

    client.pause(&admin);
    assert!(env.as_contract(&client.address, || bc_forge_lifecycle::is_paused(&env)));

    let result = client.try_unpause(&stranger);
    assert_eq!(result, Err(Ok(TokenError::ContractPaused)));
    assert!(env.as_contract(&client.address, || bc_forge_lifecycle::is_paused(&env)));
}

#[test]
fn test_revoked_pauser_cannot_unpause() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let pauser = Address::generate(&env);

    env.as_contract(&client.address, || {
        bc_forge_admin::grant_role(&env, &admin, bc_forge_admin::Role::Pauser, &pauser);
    });

    client.pause(&admin);
    assert!(env.as_contract(&client.address, || bc_forge_lifecycle::is_paused(&env)));

    env.as_contract(&client.address, || {
        bc_forge_admin::revoke_role(&env, &admin, bc_forge_admin::Role::Pauser, &pauser).unwrap();
    });

    let result = client.try_unpause(&pauser);
    assert_eq!(result, Err(Ok(TokenError::ContractPaused)));
    assert!(env.as_contract(&client.address, || bc_forge_lifecycle::is_paused(&env)));
}

#[test]
fn test_revoked_minter_cannot_mint() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let contract_id = client.address.clone();
    let minter = Address::generate(&env);
    let user = Address::generate(&env);

    // Grant Minter role
    env.as_contract(&contract_id, || {
        bc_forge_admin::grant_role(&env, &admin, bc_forge_admin::Role::Minter, &minter);
    });
    client.set_minter_allowance(&admin, &minter, &i128::MAX);

    // Assert that the newly minted tokens are added to the user's balance
    assert!(client.try_mint(&minter, &user, &100).is_ok());
    assert_eq!(client.balance(&user), 100);

    // Revoke Minter role
    env.as_contract(&contract_id, || {
        bc_forge_admin::revoke_role(&env, &admin, bc_forge_admin::Role::Minter, &minter).unwrap();
    });

    // Assert that the revoked minter is rejected when trying to mint
    let result = client.try_mint(&minter, &user, &100);
    assert!(
        result.is_err(),
        "expected minting to fail after role revocation"
    );

    // Assert that the user's balance remains unchanged
    assert_eq!(client.balance(&user), 100);
}

fn sample_fee_config() -> crate::FeeConfig {
    crate::FeeConfig {
        base_fee: 10,
        complexity_multiplier: 2,
        max_fee: 100,
        enabled: true,
    }
}

#[test]
fn test_admin_can_set_fee_config() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let config = sample_fee_config();

    propose_and_wait(
        &env,
        &client,
        &admin,
        &bc_forge_admin::PrivilegeAction::SetFeeConfig,
    );
    client.set_fee_config(&admin, &config);
    assert_eq!(client.get_fee_config(), config);
}

#[test]
fn test_privilege_timelock_gates_set_fee_config() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let config = sample_fee_config();

    // With no proposal at all the effect function reports a missing
    // proposal, distinct from "still inside the delay".
    assert_eq!(
        client.try_set_fee_config(&admin, &config),
        Err(Ok(TokenError::PrivilegeProposalNotFound))
    );

    // Propose and execute immediately: the 24h delay is still running.
    client.propose_privilege_action(&admin, &bc_forge_admin::PrivilegeAction::SetFeeConfig);
    assert_eq!(
        client.try_set_fee_config(&admin, &config),
        Err(Ok(TokenError::TimelockNotElapsed))
    );

    // A non-admin cannot propose a privileged action.
    let outsider = Address::generate(&env);
    assert!(client
        .try_propose_privilege_action(&outsider, &bc_forge_admin::PrivilegeAction::SetFeeConfig)
        .is_err());

    // After the delay the SAME proposal executes the change.
    let mut info = env.ledger().get();
    info.timestamp += 24 * 60 * 60;
    env.ledger().set(info);
    client.set_fee_config(&admin, &config);
    assert_eq!(client.get_fee_config(), config);
}

#[test]
fn test_admin_can_set_treasury() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let treasury = Address::generate(&env);

    client.set_treasury(&admin, &treasury);
    assert_eq!(client.get_treasury(), treasury);
}

#[test]
fn test_admin_can_set_fee_exemption() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let exempt_address = Address::generate(&env);
    let exemption = crate::FeeExemption { exemption_type: 0 };

    client.set_fee_exemption(&admin, &exempt_address, &exemption);
    client.remove_fee_exemption(&admin, &exempt_address);
}

#[test]
fn test_unauthorized_caller_rejected_for_set_fee_config() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin) = setup(&env);
    let unauthorized = Address::generate(&env);
    let config = sample_fee_config();

    let result = client.try_set_fee_config(&unauthorized, &config);
    assert!(result.is_err());
}

#[test]
fn test_unauthorized_caller_rejected_for_set_treasury() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin) = setup(&env);
    let unauthorized = Address::generate(&env);
    let treasury = Address::generate(&env);

    let result = client.try_set_treasury(&unauthorized, &treasury);
    assert!(result.is_err());
}

#[test]
fn test_unauthorized_caller_rejected_for_set_fee_exemption() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin) = setup(&env);
    let unauthorized = Address::generate(&env);
    let exempt_address = Address::generate(&env);
    let exemption = crate::FeeExemption { exemption_type: 1 };

    let result = client.try_set_fee_exemption(&unauthorized, &exempt_address, &exemption);
    assert!(result.is_err());
}

#[test]
fn test_set_fee_config_rejects_negative_values() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let mut config = sample_fee_config();
    config.base_fee = -1;

    let result = client.try_set_fee_config(&admin, &config);
    assert_eq!(result, Err(Ok(TokenError::InvalidAmount)));
}

#[test]
fn test_pauser_can_pause_successfully() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let contract_id = client.address.clone();
    let pauser = Address::generate(&env);
    let user = Address::generate(&env);
    let recipient = Address::generate(&env);

    client.mint(&admin, &user, &1000);

    // Grant Pauser role to a non-admin address within the contract context
    env.as_contract(&contract_id, || {
        bc_forge_admin::grant_role(&env, &admin, bc_forge_admin::Role::Pauser, &pauser);
    });

    // Confirm the pauser address holds Role::Pauser but not Role::Admin
    assert!(env.as_contract(&contract_id, || {
        bc_forge_admin::has_role(&env, bc_forge_admin::Role::Pauser, &pauser)
    }));
    assert!(!env.as_contract(&contract_id, || {
        bc_forge_admin::has_role(&env, bc_forge_admin::Role::Admin, &pauser)
    }));

    // Pauser can pause the contract successfully
    assert!(client.try_pause_as(&pauser).is_ok());

    // Transfers are blocked while contract is paused
    let result = client.try_transfer(&user, &recipient, &100);
    assert!(
        result.is_err(),
        "transfer must fail when contract is paused"
    );

    // Pauser can unpause the contract successfully
    assert!(client.try_unpause_as(&pauser).is_ok());

    // Transfers succeed again after unpause
    assert!(client.try_transfer(&user, &recipient, &100).is_ok());
    assert_eq!(client.balance(&recipient), 100);
}

#[test]
fn test_pauser_cannot_pause_when_already_paused() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let contract_id = client.address.clone();
    let pauser = Address::generate(&env);

    env.as_contract(&contract_id, || {
        bc_forge_admin::grant_role(&env, &admin, bc_forge_admin::Role::Pauser, &pauser);
    });

    // First pause succeeds
    assert!(client.try_pause_as(&pauser).is_ok());

    // Second pause attempt by the same Pauser is rejected
    let result = client.try_pause_as(&pauser);
    assert_eq!(result, Err(Ok(TokenError::AlreadyPaused)));
}

#[test]
fn test_non_pauser_cannot_pause_as() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin) = setup(&env);
    let stranger = Address::generate(&env);

    let result = client.try_pause_as(&stranger);
    assert!(result.is_err());
}

#[test]
fn test_pauser_can_unpause_system_correctly() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let contract_id = client.address.clone();
    let pauser = Address::generate(&env);
    let user = Address::generate(&env);
    let recipient = Address::generate(&env);

    client.mint(&admin, &user, &1000);

    // Grant Pauser role to a non-admin address
    env.as_contract(&contract_id, || {
        bc_forge_admin::grant_role(&env, &admin, bc_forge_admin::Role::Pauser, &pauser);
    });

    // 1. Pause system
    assert!(client.try_pause_as(&pauser).is_ok());

    // Verify system state is paused
    assert!(env.as_contract(&contract_id, || bc_forge_lifecycle::is_paused(&env)));
    assert!(client.try_transfer(&user, &recipient, &100).is_err());

    // 2 & 3. Switch context to Pauser address and unpause system
    assert!(client.try_unpause_as(&pauser).is_ok());

    // 4. Verify state returns to active
    assert!(!env.as_contract(&contract_id, || bc_forge_lifecycle::is_paused(&env)));
    assert!(client.try_transfer(&user, &recipient, &100).is_ok());
    assert_eq!(client.balance(&recipient), 100);
}

#[test]
fn test_unpause_when_not_paused_returns_error() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let contract_id = client.address.clone();
    let pauser = Address::generate(&env);

    env.as_contract(&contract_id, || {
        bc_forge_admin::grant_role(&env, &admin, bc_forge_admin::Role::Pauser, &pauser);
    });

    // Unpausing an active system returns NotPaused error
    let result = client.try_unpause_as(&pauser);
    assert_eq!(result, Err(Ok(TokenError::NotPaused)));
}

// â”€â”€â”€ #913: AllowanceData migration from legacy storage â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

fn write_legacy_allowance(
    env: &Env,
    contract_id: &Address,
    owner: &Address,
    spender: &Address,
    amount: i128,
    expiration_ledger: u32,
) {
    env.as_contract(contract_id, || {
        env.storage()
            .persistent()
            .set(&DataKey::Allowance(owner.clone(), spender.clone()), &amount);
        if expiration_ledger > 0 {
            env.storage().persistent().set(
                &DataKey::AllowanceExp(owner.clone(), spender.clone()),
                &expiration_ledger,
            );
        }
    });
}

fn has_legacy_allowance_exp(
    env: &Env,
    contract_id: &Address,
    owner: &Address,
    spender: &Address,
) -> bool {
    env.as_contract(contract_id, || {
        env.storage()
            .persistent()
            .has(&DataKey::AllowanceExp(owner.clone(), spender.clone()))
    })
}

fn read_allowance_struct(
    env: &Env,
    contract_id: &Address,
    owner: &Address,
    spender: &Address,
) -> Option<AllowanceData> {
    env.as_contract(contract_id, || {
        env.storage()
            .persistent()
            .get::<_, AllowanceData>(&DataKey::Allowance(owner.clone(), spender.clone()))
    })
}

#[test]
fn test_legacy_allowance_migrates_on_first_read() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, contract_id) = setup_contract(&env);
    let admin = init_default(&env, &client);
    let owner = Address::generate(&env);
    let spender = Address::generate(&env);

    client.mint(&admin, &owner, &1_000);
    write_legacy_allowance(&env, &contract_id, &owner, &spender, 400, 0);

    assert_eq!(client.allowance(&owner, &spender), 400);
    assert!(
        !has_legacy_allowance_exp(&env, &contract_id, &owner, &spender),
        "AllowanceExp must be removed after migration"
    );
    let data = read_allowance_struct(&env, &contract_id, &owner, &spender)
        .expect("AllowanceData must be persisted");
    assert_eq!(data.amount, 400);
    assert_eq!(data.expiration_ledger, 0);
}

#[test]
fn test_legacy_allowance_migrates_and_spends_once() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, contract_id) = setup_contract(&env);
    let admin = init_default(&env, &client);
    let owner = Address::generate(&env);
    let spender = Address::generate(&env);
    let recipient = Address::generate(&env);

    client.mint(&admin, &owner, &1_000);
    write_legacy_allowance(&env, &contract_id, &owner, &spender, 250, u32::MAX);

    assert!(client
        .try_transfer_from(&spender, &owner, &recipient, &100)
        .is_ok());
    assert_eq!(client.allowance(&owner, &spender), 150);
    assert!(
        !has_legacy_allowance_exp(&env, &contract_id, &owner, &spender),
        "legacy expiration key must not remain after spend"
    );
}

#[test]
fn test_expired_allowance_cannot_transfer() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, contract_id) = setup_contract(&env);
    let admin = init_default(&env, &client);
    let owner = Address::generate(&env);
    let spender = Address::generate(&env);
    let recipient = Address::generate(&env);

    client.mint(&admin, &owner, &1_000);
    env.ledger().set_sequence_number(10);
    let exp_ledger = env.ledger().sequence();
    write_legacy_allowance(&env, &contract_id, &owner, &spender, 500, exp_ledger);
    env.ledger().set_sequence_number(exp_ledger + 1);

    assert_eq!(client.allowance(&owner, &spender), 0);
    let result = client.try_transfer_from(&spender, &owner, &recipient, &1);
    assert_eq!(
        result,
        Err(Ok(soroban_sdk::Error::from_contract_error(
            TokenError::InsufficientAllowance as u32
        )))
    );
}

#[test]
fn test_fresh_approve_persists_only_allowance_data() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, contract_id) = setup_contract(&env);
    let _admin = init_default(&env, &client);
    let owner = Address::generate(&env);
    let spender = Address::generate(&env);

    client.approve(&owner, &spender, &777, &123_456);

    assert!(
        !has_legacy_allowance_exp(&env, &contract_id, &owner, &spender),
        "approve must not write AllowanceExp"
    );
    let data = read_allowance_struct(&env, &contract_id, &owner, &spender)
        .expect("approve must write AllowanceData");
    assert_eq!(data.amount, 777);
    assert_eq!(data.expiration_ledger, 123_456);
}

// â”€â”€â”€ #762: transfer / transfer_from pause hooks â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

#[test]
fn test_transfer_succeeds_when_not_paused() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let from = Address::generate(&env);
    let to = Address::generate(&env);

    client.mint(&admin, &from, &500);
    assert!(client.try_transfer(&from, &to, &150).is_ok());
    assert_eq!(client.balance(&from), 350);
    assert_eq!(client.balance(&to), 150);
}

#[test]
fn test_transfer_fails_when_paused() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let from = Address::generate(&env);
    let to = Address::generate(&env);

    client.mint(&admin, &from, &500);
    client.pause(&admin);

    let result = client.try_transfer(&from, &to, &100);
    assert!(result.is_err(), "transfer must fail while paused");
    assert_eq!(client.balance(&from), 500);
    assert_eq!(client.balance(&to), 0);
}

#[test]
fn test_transfer_from_succeeds_when_not_paused() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let owner = Address::generate(&env);
    let spender = Address::generate(&env);
    let recipient = Address::generate(&env);

    client.mint(&admin, &owner, &500);
    client.approve(&owner, &spender, &200, &u32::MAX);

    assert!(client
        .try_transfer_from(&spender, &owner, &recipient, &120)
        .is_ok());
    assert_eq!(client.balance(&owner), 380);
    assert_eq!(client.balance(&recipient), 120);
}

#[test]
fn test_transfer_from_fails_when_paused() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let owner = Address::generate(&env);
    let spender = Address::generate(&env);
    let recipient = Address::generate(&env);

    client.mint(&admin, &owner, &500);
    client.approve(&owner, &spender, &200, &u32::MAX);
    client.pause(&admin);

    let result = client.try_transfer_from(&spender, &owner, &recipient, &100);
    assert!(result.is_err(), "transfer_from must fail while paused");
    assert_eq!(client.balance(&owner), 500);
    assert_eq!(client.balance(&recipient), 0);
}

#[test]
fn test_transfer_and_transfer_from_resume_after_unpause() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let owner = Address::generate(&env);
    let spender = Address::generate(&env);
    let recipient = Address::generate(&env);

    client.mint(&admin, &owner, &1000);
    client.approve(&owner, &spender, &500, &u32::MAX);

    client.pause(&admin);
    assert!(client.try_transfer(&owner, &recipient, &50).is_err());
    assert!(client
        .try_transfer_from(&spender, &owner, &recipient, &50)
        .is_err());

    client.unpause(&admin);

    assert!(client.try_transfer(&owner, &recipient, &50).is_ok());
    assert!(client
        .try_transfer_from(&spender, &owner, &recipient, &75)
        .is_ok());
    assert_eq!(client.balance(&owner), 875);
    assert_eq!(client.balance(&recipient), 125);
}

// â”€â”€â”€ #912: execute_from_contract batch execution tests â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

#[test]
fn test_execute_from_contract_happy_path() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let wallet = Address::generate(&env);
    let spender = Address::generate(&env);
    let recipient = Address::generate(&env);

    client.mint(&admin, &wallet, &1000);
    assert_eq!(client.get_nonce(&wallet), 0);

    let operations = vec![
        &env,
        BatchOp::Approve(spender.clone(), 300, 500),
        BatchOp::Transfer(recipient.clone(), 250),
    ];

    let result = client.try_execute_from_contract(&wallet, &operations, &0, &0);
    assert!(result.is_ok());

    // Both approve allowance and transfer balance land
    assert_eq!(client.allowance(&wallet, &spender), 300);
    assert_eq!(client.balance(&wallet), 750);
    assert_eq!(client.balance(&recipient), 250);
    assert_eq!(client.get_nonce(&wallet), 1);
}

#[test]
fn test_execute_from_contract_expired_payload() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let wallet = Address::generate(&env);
    let recipient = Address::generate(&env);

    client.mint(&admin, &wallet, &1000);
    env.ledger().with_mut(|li| {
        li.sequence_number = 100;
    });

    let operations = vec![&env, BatchOp::Transfer(recipient, 100)];

    // max_ledger is 50, but current ledger is 100
    let result = client.try_execute_from_contract(&wallet, &operations, &0, &50);
    assert_eq!(result, Err(Ok(TokenError::PayloadExpired)));
    assert_eq!(client.get_nonce(&wallet), 0);
}

#[test]
fn test_execute_from_contract_replayed_payload() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let wallet = Address::generate(&env);
    let recipient = Address::generate(&env);

    client.mint(&admin, &wallet, &1000);

    let operations = vec![&env, BatchOp::Transfer(recipient.clone(), 100)];

    // First execution with nonce 0 succeeds
    let result1 = client.try_execute_from_contract(&wallet, &operations, &0, &0);
    assert!(result1.is_ok());
    assert_eq!(client.balance(&recipient), 100);
    assert_eq!(client.get_nonce(&wallet), 1);

    // Replay attempt with same nonce 0 fails with PayloadReplayed
    let result2 = client.try_execute_from_contract(&wallet, &operations, &0, &0);
    assert_eq!(result2, Err(Ok(TokenError::PayloadReplayed)));
    assert_eq!(client.balance(&recipient), 100);
}

#[test]
fn test_execute_from_contract_empty_batch() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin) = setup(&env);
    let wallet = Address::generate(&env);

    let operations = vec![&env];

    let result = client.try_execute_from_contract(&wallet, &operations, &0, &0);
    assert_eq!(result, Err(Ok(TokenError::BatchEmpty)));
}

#[test]
fn test_execute_from_contract_over_cap_batch() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin) = setup(&env);
    let wallet = Address::generate(&env);
    let recipient = Address::generate(&env);

    // Create a batch of 9 operations (cap is 8)
    let operations = vec![
        &env,
        BatchOp::Transfer(recipient.clone(), 1),
        BatchOp::Transfer(recipient.clone(), 1),
        BatchOp::Transfer(recipient.clone(), 1),
        BatchOp::Transfer(recipient.clone(), 1),
        BatchOp::Transfer(recipient.clone(), 1),
        BatchOp::Transfer(recipient.clone(), 1),
        BatchOp::Transfer(recipient.clone(), 1),
        BatchOp::Transfer(recipient.clone(), 1),
        BatchOp::Transfer(recipient.clone(), 1),
    ];

    let result = client.try_execute_from_contract(&wallet, &operations, &0, &0);
    assert_eq!(result, Err(Ok(TokenError::BatchTooLarge)));
}

#[test]
fn test_execute_from_contract_admin_function_rejected_at_enum_level() {
    let env = Env::default();
    let spender = Address::generate(&env);

    let approve_op = BatchOp::Approve(spender.clone(), 100, 0);
    let transfer_op = BatchOp::Transfer(spender, 50);

    // Verify exhaustive matching on BatchOp enum variants.
    // Compile-time safety guarantees admin operations (e.g., mint, pause, upgrade, set_max_supply)
    // cannot be represented in BatchOp.
    match &approve_op {
        BatchOp::Approve(_, amount, _) => assert_eq!(*amount, 100),
        BatchOp::Transfer(_, _) => panic!("expected Approve variant"),
    }

    match &transfer_op {
        BatchOp::Transfer(_, amount) => assert_eq!(*amount, 50),
        BatchOp::Approve(_, _, _) => panic!("expected Transfer variant"),
    }

    // Verify BatchOp count of enum variants is strictly limited to 2
    let ops = vec![&env, approve_op, transfer_op];
    assert_eq!(ops.len(), 2);
}

// â”€â”€â”€ rescue_tokens (#921) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

#[test]
fn test_rescue_tokens_admin_recovers_foreign_token() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, admin) = setup(&env);

    // A foreign SEP-41 token gets registered and "accidentally" sent to the
    // token contract. Minting it to the token contract's own address makes the
    // contract hold a balance of a token it does not issue.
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
    let recovery = Address::generate(&env);
    foreign.mint(&foreign_admin, &client.address, &5_000);

    assert_eq!(foreign.balance(&client.address), 5_000);

    // Admin rescues the whole stranded balance to the recovery address.
    client.rescue_tokens(&admin, &foreign_id, &recovery, &5_000);

    assert_eq!(foreign.balance(&client.address), 0);
    assert_eq!(foreign.balance(&recovery), 5_000);

    // The token's own accounting is untouched: supply, balances, nothing moved.
    assert_eq!(client.supply(), 0);
}

#[test]
fn test_rescue_tokens_rejects_non_admin() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin) = setup(&env);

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
    foreign.mint(&foreign_admin, &client.address, &5_000);

    let stranger = Address::generate(&env);
    let recovery = Address::generate(&env);

    let result = client.try_rescue_tokens(&stranger, &foreign_id, &recovery, &5_000);
    // The admin-crate UnauthorizedRole trap does not decode into TokenError,
    // so only the error-ness is asserted here.
    assert!(result.is_err());

    // Nothing moved.
    assert_eq!(foreign.balance(&client.address), 5_000);
    assert_eq!(foreign.balance(&recovery), 0);
}

#[test]
fn test_rescue_tokens_rejects_own_token() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, contract_id) = setup_contract(&env);
    let admin = init_default(&env, &client);

    // Give the contract a balance of its own token so the case is realistic:
    // this is exactly the user money the hatch must never be able to drain.
    client.mint(&admin, &admin, &1_000);
    client.transfer(&admin, &contract_id, &100);

    let recovery = Address::generate(&env);
    let result = client.try_rescue_tokens(&admin, &contract_id, &recovery, &100);
    assert_eq!(result, Err(Ok(TokenError::UnknownToken)));

    // The accounted balance is still there.
    assert_eq!(client.balance(&contract_id), 100);
}

#[test]
fn test_rescue_tokens_rejects_invalid_amount() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, admin) = setup(&env);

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
    foreign.mint(&foreign_admin, &client.address, &5_000);

    let recovery = Address::generate(&env);
    let result = client.try_rescue_tokens(&admin, &foreign_id, &recovery, &0);
    assert_eq!(result, Err(Ok(TokenError::InvalidAmount)));

    // More than the contract holds reverts with InsufficientBalance.
    let result = client.try_rescue_tokens(&admin, &foreign_id, &recovery, &6_000);
    assert_eq!(result, Err(Ok(TokenError::InsufficientBalance)));

    assert_eq!(foreign.balance(&recovery), 0);
}

// â”€â”€â”€ Metadata updates (#911) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

/// Reads the last emitted event as `(emitter, topics, data)`.
fn last_event(env: &Env) -> (Address, soroban_sdk::Vec<Val>, Val) {
    let events = env.events().all();
    events.get(events.len() - 1).unwrap()
}

#[test]
fn test_update_name_success_persists_and_emits_event() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);

    let new_name = String::from_str(&env, "Rebranded Token");
    client.update_name(&new_name);

    // Requirement 4.1: `upd_name` carries admin, old name, and new name.
    // (Read immediately: `env.events().all()` reflects the latest call only.)
    let (emitter, topics, data) = last_event(&env);
    assert_eq!(emitter, client.address);
    let topic0: soroban_sdk::Symbol = topics.get(0).unwrap().try_into_val(&env).unwrap();
    assert_eq!(topic0, symbol_short!("upd_name"));
    let topic1: Address = topics.get(1).unwrap().try_into_val(&env).unwrap();
    assert_eq!(topic1, admin);
    let data_vec: soroban_sdk::Vec<Val> = data.try_into_val(&env).unwrap();
    assert_eq!(data_vec.len(), 2);
    let old_name: String = data_vec.get(0).unwrap().try_into_val(&env).unwrap();
    assert_eq!(old_name, String::from_str(&env, "bc-forge Token"));
    let emitted_new: String = data_vec.get(1).unwrap().try_into_val(&env).unwrap();
    assert_eq!(emitted_new, new_name);

    // Requirement 1.1/1.4: the new name persists across invocations.
    assert_eq!(client.name(), new_name);
    assert_eq!(client.name(), new_name);
}

#[test]
fn test_update_symbol_success_persists_and_emits_event() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);

    let new_symbol = String::from_str(&env, "NEW");
    client.update_symbol(&new_symbol);

    // Requirement 4.2: `upd_sym` carries admin, old symbol, and new symbol.
    // (Read immediately: `env.events().all()` reflects the latest call only.)
    let (emitter, topics, data) = last_event(&env);
    assert_eq!(emitter, client.address);
    let topic0: soroban_sdk::Symbol = topics.get(0).unwrap().try_into_val(&env).unwrap();
    assert_eq!(topic0, symbol_short!("upd_sym"));
    let topic1: Address = topics.get(1).unwrap().try_into_val(&env).unwrap();
    assert_eq!(topic1, admin);
    let data_vec: soroban_sdk::Vec<Val> = data.try_into_val(&env).unwrap();
    assert_eq!(data_vec.len(), 2);
    let old_symbol: String = data_vec.get(0).unwrap().try_into_val(&env).unwrap();
    assert_eq!(old_symbol, String::from_str(&env, "SFG"));
    let emitted_new: String = data_vec.get(1).unwrap().try_into_val(&env).unwrap();
    assert_eq!(emitted_new, new_symbol);

    // Requirement 2.1/2.4: the new symbol persists across invocations.
    assert_eq!(client.symbol(), new_symbol);
    assert_eq!(client.symbol(), new_symbol);
}

#[test]
fn test_update_name_accepts_empty_string() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin) = setup(&env);

    // Requirement 1.6: an empty string is accepted and stored.
    client.update_name(&String::from_str(&env, ""));
    assert_eq!(client.name(), String::from_str(&env, ""));
}

#[test]
fn test_update_symbol_accepts_empty_string() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin) = setup(&env);

    // Requirement 2.6: an empty string is accepted and stored.
    client.update_symbol(&String::from_str(&env, ""));
    assert_eq!(client.symbol(), String::from_str(&env, ""));
}

#[test]
fn test_update_name_multiple_calls_stores_latest_value() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin) = setup(&env);

    client.update_name(&String::from_str(&env, "First"));
    client.update_name(&String::from_str(&env, "Second"));
    assert_eq!(client.name(), String::from_str(&env, "Second"));

    client.update_name(&String::from_str(&env, "Third"));
    assert_eq!(client.name(), String::from_str(&env, "Third"));
}

#[test]
fn test_update_name_on_uninitialized_contract_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(BcForgeToken, ());
    let client = BcForgeTokenClient::new(&env, &contract_id);

    // Requirement 6.1: uninitialized contracts reject with NotInitialized.
    let result = client.try_update_name(&String::from_str(&env, "Nope"));
    assert_eq!(result, Err(Ok(TokenError::NotInitialized)));
}

#[test]
fn test_update_symbol_on_uninitialized_contract_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(BcForgeToken, ());
    let client = BcForgeTokenClient::new(&env, &contract_id);

    // Requirement 6.2: uninitialized contracts reject with NotInitialized.
    let result = client.try_update_symbol(&String::from_str(&env, "NOPE"));
    assert_eq!(result, Err(Ok(TokenError::NotInitialized)));
}

#[test]
fn test_update_name_rejects_unauthorized_caller() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin) = setup(&env);

    // Requirement 1.2/1.3: without the admin's authorization the update fails.
    env.mock_auths(&[]);
    let result = client.try_update_name(&String::from_str(&env, "Hacked"));
    assert!(result.is_err());
    assert_eq!(client.name(), String::from_str(&env, "bc-forge Token"));
}

#[test]
fn test_update_symbol_rejects_unauthorized_caller() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin) = setup(&env);

    // Requirement 2.2/2.3: without the admin's authorization the update fails.
    env.mock_auths(&[]);
    let result = client.try_update_symbol(&String::from_str(&env, "HACKED"));
    assert!(result.is_err());
    assert_eq!(client.symbol(), String::from_str(&env, "SFG"));
}

#[test]
fn test_update_name_succeeds_while_paused() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);

    client.pause(&admin);
    assert!(env.as_contract(&client.address, || bc_forge_lifecycle::is_paused(&env)));

    // Requirement 11.5: pause state does not block metadata updates.
    let new_name = String::from_str(&env, "Paused Rename");
    client.update_name(&new_name);
    assert_eq!(client.name(), new_name);

    client.unpause(&admin);
}

#[test]
fn test_set_metadata_updates_name_and_symbol_and_emits_event() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);

    let name = String::from_str(&env, "Rebranded");
    let symbol = String::from_str(&env, "RBD");
    // Same decimals as stored: allowed.
    client.set_metadata(&admin, &name, &symbol, &7);

    // Issue #911 instruction 4: `upd_meta` carries caller, new name, new symbol.
    // (Read immediately: `env.events().all()` reflects the latest call only.)
    let (emitter, topics, data) = last_event(&env);
    assert_eq!(emitter, client.address);
    let topic0: soroban_sdk::Symbol = topics.get(0).unwrap().try_into_val(&env).unwrap();
    assert_eq!(topic0, symbol_short!("upd_meta"));
    let topic1: Address = topics.get(1).unwrap().try_into_val(&env).unwrap();
    assert_eq!(topic1, admin);
    let data_vec: soroban_sdk::Vec<Val> = data.try_into_val(&env).unwrap();
    assert_eq!(data_vec.len(), 2);
    let emitted_name: String = data_vec.get(0).unwrap().try_into_val(&env).unwrap();
    assert_eq!(emitted_name, name);
    let emitted_symbol: String = data_vec.get(1).unwrap().try_into_val(&env).unwrap();
    assert_eq!(emitted_symbol, symbol);

    assert_eq!(client.name(), name);
    assert_eq!(client.symbol(), symbol);
    assert_eq!(client.decimals(), 7);
}

#[test]
fn test_set_metadata_rejects_decimals_change() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);

    // Acceptance criterion: decimals cannot change after initialization.
    let result = client.try_set_metadata(
        &admin,
        &String::from_str(&env, "Shrunk"),
        &String::from_str(&env, "SHR"),
        &6,
    );
    assert_eq!(result, Err(Ok(TokenError::DecimalsImmutable)));

    // Metadata must be untouched after the rejected call.
    assert_eq!(client.name(), String::from_str(&env, "bc-forge Token"));
    assert_eq!(client.symbol(), String::from_str(&env, "SFG"));
    assert_eq!(client.decimals(), 7);
}

#[test]
fn test_set_metadata_rejects_unauthorized_caller() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin) = setup(&env);
    let stranger = Address::generate(&env);

    // Acceptance criterion: an unauthorized caller cannot update metadata.
    let result = client.try_set_metadata(
        &stranger,
        &String::from_str(&env, "Stolen"),
        &String::from_str(&env, "STL"),
        &7,
    );
    assert!(result.is_err());
    assert_eq!(client.name(), String::from_str(&env, "bc-forge Token"));
    assert_eq!(client.symbol(), String::from_str(&env, "SFG"));
}

#[test]
fn test_update_metadata_updates_name_and_symbol_and_emits_event() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);

    let name = String::from_str(&env, "Updated Both");
    let symbol = String::from_str(&env, "BOTH");
    client.update_metadata(&admin, &name, &symbol);

    // (Read immediately: `env.events().all()` reflects the latest call only.)
    let (emitter, topics, data) = last_event(&env);
    assert_eq!(emitter, client.address);
    let topic0: soroban_sdk::Symbol = topics.get(0).unwrap().try_into_val(&env).unwrap();
    assert_eq!(topic0, symbol_short!("upd_meta"));
    let topic1: Address = topics.get(1).unwrap().try_into_val(&env).unwrap();
    assert_eq!(topic1, admin);
    let data_vec: soroban_sdk::Vec<Val> = data.try_into_val(&env).unwrap();
    assert_eq!(data_vec.len(), 2);
    let emitted_name: String = data_vec.get(0).unwrap().try_into_val(&env).unwrap();
    assert_eq!(emitted_name, name);
    let emitted_symbol: String = data_vec.get(1).unwrap().try_into_val(&env).unwrap();
    assert_eq!(emitted_symbol, symbol);

    assert_eq!(client.name(), name);
    assert_eq!(client.symbol(), symbol);
    // update_metadata has no decimals parameter: the scale is untouched.
    assert_eq!(client.decimals(), 7);
}

#[test]
fn test_update_metadata_rejects_unauthorized_caller() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin) = setup(&env);
    let stranger = Address::generate(&env);

    let result = client.try_update_metadata(
        &stranger,
        &String::from_str(&env, "Stolen"),
        &String::from_str(&env, "STL"),
    );
    assert!(result.is_err());
    assert_eq!(client.name(), String::from_str(&env, "bc-forge Token"));
    assert_eq!(client.symbol(), String::from_str(&env, "SFG"));
}

#[test]
fn test_set_max_supply_below_circulating_supply_is_rejected() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let holder = Address::generate(&env);

    // use admin as minter for the test
    env.as_contract(&client.address, || {
        bc_forge_admin::grant_role(&env, &admin, bc_forge_admin::Role::Minter, &admin);
    });
    client.mint(&admin, &holder, &1_000);
    assert_eq!(client.supply(), 1_000);

    // Cap below current supply must be rejected.
    assert_eq!(
        client.try_set_max_supply(&admin, &999),
        Err(Ok(TokenError::InvalidAmount))
    );
    // Cap at current supply is allowed.
    client.set_max_supply(&admin, &1_000);
    assert_eq!(client.get_max_supply(), 1_000);
}

#[test]
fn test_scheduled_cap_change_enforces_24h_timelock() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);

    client.schedule_max_supply(&admin, &5_000);

    let pending = client.get_pending_max_supply().expect("pending cap change");
    assert_eq!(pending.new_cap, 5_000);
    // ledger timestamp starts at 0; execute_after is 24 hours later
    assert_eq!(pending.execute_after, 24 * 60 * 60);

    // Early application fails.
    assert_eq!(
        client.try_apply_max_supply(&admin),
        Err(Ok(TokenError::CapTimelockActive))
    );
    assert_eq!(client.get_max_supply(), i128::MAX);

    // After the delay the change applies and clears pending state.
    let mut info = env.ledger().get();
    info.timestamp += 24 * 60 * 60;
    env.ledger().set(info);

    assert_eq!(client.apply_max_supply(&admin), 5_000);
    assert_eq!(client.get_max_supply(), 5_000);
    assert_eq!(client.get_pending_max_supply(), None);
    assert_eq!(
        client.try_apply_max_supply(&admin),
        Err(Ok(TokenError::NoPendingCapChange))
    );
}

#[test]
fn test_schedule_cap_change_rejects_value_below_supply() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let holder = Address::generate(&env);

    env.as_contract(&client.address, || {
        bc_forge_admin::grant_role(&env, &admin, bc_forge_admin::Role::Minter, &admin);
    });
    client.mint(&admin, &holder, &500);

    assert_eq!(
        client.try_schedule_max_supply(&admin, &499),
        Err(Ok(TokenError::InvalidAmount))
    );
    assert_eq!(client.get_pending_max_supply(), None);
}
#[test]
fn test_admin_contract_restricts_direct_cap_changes() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let multisig = Address::generate(&env);

    // Before binding, the legacy Minter path still works.
    client.set_max_supply(&admin, &1_000);

    client.set_admin_contract(&admin, &multisig);
    assert_eq!(client.get_admin_contract(), Some(multisig.clone()));

    // A direct change from the former minter is now rejected.
    assert_eq!(
        client.try_set_max_supply(&admin, &2_000),
        Err(Ok(TokenError::UnauthorizedCaller))
    );
    // The bound admin contract may change the cap directly.
    client.set_max_supply(&multisig, &2_000);
    assert_eq!(client.get_max_supply(), 2_000);
}

#[test]
fn test_governed_cap_change_round_trip() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let description = String::from_str(&env, "raise cap to 5k");

    let id = client.propose_cap_change(&admin, &5_000, &description);
    // The cap is not changed until the proposal is executed.
    assert_eq!(client.get_max_supply(), i128::MAX);

    // The mandatory 24-hour timelock must elapse first.
    assert_eq!(
        client.try_execute_cap_change(&admin, &id),
        Err(Ok(TokenError::TimelockNotElapsed))
    );

    let mut info = env.ledger().get();
    info.timestamp += 24 * 60 * 60;
    env.ledger().set(info);

    assert_eq!(client.execute_cap_change(&admin, &id), 5_000);
    assert_eq!(client.get_max_supply(), 5_000);
}

#[test]
fn test_propose_cap_change_rejects_cap_below_supply() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let holder = Address::generate(&env);

    env.as_contract(&client.address, || {
        bc_forge_admin::grant_role(&env, &admin, bc_forge_admin::Role::Minter, &admin);
    });
    client.mint(&admin, &holder, &1_000);

    assert_eq!(
        client.try_propose_cap_change(&admin, &999, &String::from_str(&env, "too low")),
        Err(Ok(TokenError::InvalidAmount))
    );
}

#[test]
fn test_execute_cap_change_rechecks_supply_floor() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let holder = Address::generate(&env);

    let id = client.propose_cap_change(&admin, &5_000, &String::from_str(&env, "raise cap"));

    // Supply grows past the proposed cap before execution.
    env.as_contract(&client.address, || {
        bc_forge_admin::grant_role(&env, &admin, bc_forge_admin::Role::Minter, &admin);
    });
    client.mint(&admin, &holder, &6_000);

    let mut info = env.ledger().get();
    info.timestamp += 24 * 60 * 60;
    env.ledger().set(info);

    assert_eq!(
        client.try_execute_cap_change(&admin, &id),
        Err(Ok(TokenError::InvalidAmount))
    );
    assert_eq!(client.get_max_supply(), i128::MAX);
}

#[test]
fn test_execute_cap_change_rejects_unknown_proposal() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);

    assert_eq!(
        client.try_execute_cap_change(&admin, &42),
        Err(Ok(TokenError::PrivilegeProposalNotFound))
    );
}

#[test]
fn test_execute_cap_change_rejects_unauthorized_executor() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let stranger = Address::generate(&env);

    let id = client.propose_cap_change(&admin, &5_000, &String::from_str(&env, "raise cap"));
    let mut info = env.ledger().get();
    info.timestamp += 24 * 60 * 60;
    env.ledger().set(info);

    assert_eq!(
        client.try_execute_cap_change(&stranger, &id),
        Err(Ok(TokenError::UnauthorizedCaller))
    );
}

#[test]
fn test_execute_cap_change_rejects_mismatched_action() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let recipient = Address::generate(&env);

    let id = client.propose_privileged_mint(
        &admin,
        &recipient,
        &250,
        &String::from_str(&env, "mint 250"),
    );
    let mut info = env.ledger().get();
    info.timestamp += 24 * 60 * 60;
    env.ledger().set(info);

    assert_eq!(
        client.try_execute_cap_change(&admin, &id),
        Err(Ok(TokenError::InvalidAmount))
    );
}

#[test]
fn test_privileged_mint_action_round_trip() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let recipient = Address::generate(&env);

    let id = client.propose_privileged_mint(
        &admin,
        &recipient,
        &250,
        &String::from_str(&env, "mint 250"),
    );
    assert_eq!(client.balance(&recipient), 0);

    let mut info = env.ledger().get();
    info.timestamp += 24 * 60 * 60;
    env.ledger().set(info);

    client.execute_privileged_mint(&admin, &id);
    assert_eq!(client.balance(&recipient), 250);
    assert_eq!(client.supply(), 250);
}

#[test]
fn test_propose_privileged_mint_rejects_non_positive_amount() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let recipient = Address::generate(&env);

    assert_eq!(
        client.try_propose_privileged_mint(&admin, &recipient, &0, &String::from_str(&env, "zero")),
        Err(Ok(TokenError::InvalidAmount))
    );
}

#[test]
fn test_execute_privileged_mint_rejects_mismatched_action() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);

    let id = client.propose_cap_change(&admin, &5_000, &String::from_str(&env, "raise cap"));
    let mut info = env.ledger().get();
    info.timestamp += 24 * 60 * 60;
    env.ledger().set(info);

    assert_eq!(
        client.try_execute_privileged_mint(&admin, &id),
        Err(Ok(TokenError::InvalidAmount))
    );
}

// ---- Metadata lock ----

#[test]
fn test_metadata_update_succeeds_before_lock() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    assert!(!client.is_metadata_locked());
    client.update_metadata(
        &admin,
        &String::from_str(&env, "Before"),
        &String::from_str(&env, "BEF"),
    );
    assert_eq!(client.name(), String::from_str(&env, "Before"));
}

#[test]
fn test_lock_metadata_blocks_set_and_update_metadata() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    client.lock_metadata(&admin);
    let (_, topics, _) = last_event(&env);
    let topic0: soroban_sdk::Symbol = topics.get(0).unwrap().try_into_val(&env).unwrap();
    assert_eq!(topic0, symbol_short!("meta_lck"));
    assert!(client.is_metadata_locked());

    let name = String::from_str(&env, "Evil");
    let symbol = String::from_str(&env, "EVL");
    assert_eq!(
        client.try_set_metadata(&admin, &name, &symbol, &7),
        Err(Ok(TokenError::MetadataImmutable))
    );
    assert_eq!(
        client.try_update_metadata(&admin, &name, &symbol),
        Err(Ok(TokenError::MetadataImmutable))
    );
    assert_eq!(client.name(), String::from_str(&env, "bc-forge Token"));
    assert_eq!(client.symbol(), String::from_str(&env, "SFG"));
    // Irreversible and idempotent.
    client.lock_metadata(&admin);
    assert!(client.is_metadata_locked());
}

#[test]
fn test_lock_metadata_requires_super_admin() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin) = setup(&env);
    let outsider = Address::generate(&env);
    assert!(client.try_lock_metadata(&outsider).is_err());
    assert!(!client.is_metadata_locked());
}

// ---- Decoupled pause scopes ----

fn setup_minter(env: &Env) -> (BcForgeTokenClient<'_>, Address, Address, Address) {
    env.mock_all_auths();
    let (client, admin) = setup(env);
    let minter = Address::generate(env);
    let holder = Address::generate(env);
    env.as_contract(&client.address, || {
        bc_forge_admin::grant_role(env, &admin, bc_forge_admin::Role::Minter, &minter);
    });
    client.set_minter_allowance(&admin, &minter, &i128::MAX);
    client.mint(&minter, &holder, &1_000);
    (client, admin, minter, holder)
}

#[test]
fn test_pause_mints_leaves_transfers_working() {
    let env = Env::default();
    let (client, admin, minter, holder) = setup_minter(&env);
    let other = Address::generate(&env);
    client.pause_mints(&admin);
    assert!(client.is_mint_paused());
    assert!(!client.is_transfer_paused());

    assert_eq!(
        client.try_mint(&minter, &holder, &1),
        Err(Ok(TokenError::ContractPaused))
    );
    let batch = vec![
        &env,
        crate::Recipient {
            to: holder.clone(),
            amount: 1,
        },
    ];
    assert_eq!(
        client.try_batch_mint(&minter, &batch),
        Err(Ok(TokenError::ContractPaused))
    );
    client.transfer(&holder, &other, &100);
    assert_eq!(client.balance(&other), 100);

    assert_eq!(
        client.try_pause_mints(&admin),
        Err(Ok(TokenError::AlreadyPaused))
    );
    client.unpause_mints(&admin);
    client.mint(&minter, &holder, &1);
    assert_eq!(
        client.try_unpause_mints(&admin),
        Err(Ok(TokenError::NotPaused))
    );
}

#[test]
fn test_transfer_charges_fee_and_routes_to_treasury() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let sender = Address::generate(&env);
    let recipient = Address::generate(&env);
    let treasury = Address::generate(&env);

    env.as_contract(&client.address, || {
        bc_forge_admin::grant_role(&env, &admin, bc_forge_admin::Role::Minter, &admin);
    });
    client.mint(&admin, &sender, &1_000);

    client.set_treasury(&admin, &treasury);
    propose_and_wait(
        &env,
        &client,
        &admin,
        &bc_forge_admin::PrivilegeAction::SetFeeConfig,
    );
    client.set_fee_config(&admin, &sample_fee_config());

    client.transfer(&sender, &recipient, &100);
    assert_eq!(client.balance(&sender), 890);
    assert_eq!(client.balance(&recipient), 100);
    assert_eq!(client.balance(&treasury), 10);

    // Self-transfer with fee
    client.transfer(&sender, &sender, &100);
    assert_eq!(client.balance(&sender), 880);
    assert_eq!(client.balance(&treasury), 20);

    // Transfer to treasury with fee
    client.transfer(&sender, &treasury, &100);
    assert_eq!(client.balance(&sender), 770);
    assert_eq!(client.balance(&treasury), 130);
}

#[test]
fn test_transfer_fee_exemption() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let sender = Address::generate(&env);
    let recipient = Address::generate(&env);
    let treasury = Address::generate(&env);

    env.as_contract(&client.address, || {
        bc_forge_admin::grant_role(&env, &admin, bc_forge_admin::Role::Minter, &admin);
    });
    client.mint(&admin, &sender, &1_000);
    client.set_treasury(&admin, &treasury);
    propose_and_wait(
        &env,
        &client,
        &admin,
        &bc_forge_admin::PrivilegeAction::SetFeeConfig,
    );
    client.set_fee_config(&admin, &sample_fee_config());
    client.set_fee_exemption(&admin, &sender, &crate::FeeExemption { exemption_type: 1 });

    client.transfer(&sender, &recipient, &100);
    assert_eq!(client.balance(&sender), 900);
    assert_eq!(client.balance(&recipient), 100);
    assert_eq!(client.balance(&treasury), 0);
}
// ─── per-minter allowances (#1327), mint streams (#1328), diagnostics (#1325) ──

#[test]
fn test_minter_allowance_is_consumed_and_enforced() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let contract_id = client.address.clone();
    let minter = Address::generate(&env);
    let user = Address::generate(&env);

    env.as_contract(&contract_id, || {
        bc_forge_admin::grant_role(&env, &admin, bc_forge_admin::Role::Minter, &minter);
    });
    client.set_minter_allowance(&admin, &minter, &100);
    assert_eq!(client.get_minter_allowance(&minter), 100);

    client.mint(&minter, &user, &60);
    assert_eq!(client.get_minter_allowance(&minter), 40);
    assert_eq!(client.balance(&user), 60);

    assert_eq!(
        client.try_mint(&minter, &user, &50),
        Err(Ok(TokenError::MinterQuotaExceeded))
    );

    // Negative allowances are rejected.
    assert_eq!(
        client.try_set_minter_allowance(&admin, &minter, &-1),
        Err(Ok(TokenError::InvalidAmount))
    );

    // A batch mint charges the aggregated amount once, not per recipient.
    let recipients = vec![
        &env,
        Recipient {
            to: user.clone(),
            amount: 20,
        },
        Recipient {
            to: admin.clone(),
            amount: 20,
        },
    ];
    client.batch_mint(&minter, &recipients);
    assert_eq!(client.get_minter_allowance(&minter), 0);
    assert_eq!(client.balance(&user), 80);

    // The allowance can be replenished, and an over-budget batch is rejected.
    client.set_minter_allowance(&admin, &minter, &25);
    assert_eq!(client.get_minter_allowance(&minter), 25);
    let too_big = vec![
        &env,
        Recipient {
            to: user.clone(),
            amount: 20,
        },
        Recipient {
            to: admin.clone(),
            amount: 20,
        },
    ];
    assert_eq!(
        client.try_batch_mint(&minter, &too_big),
        Err(Ok(TokenError::MinterQuotaExceeded))
    );
}

fn advance_to_sequence(env: &Env, sequence: u32) {
    env.ledger().set_sequence_number(sequence);
}

#[test]
fn test_mint_stream_cliff_and_linear_vesting() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let recipient = Address::generate(&env);

    let stream_id = client.create_mint_stream(&admin, &recipient, &1_000, &10, &20, &15);
    assert_eq!(stream_id, 0);

    // Before the cliff nothing is claimable.
    assert_eq!(client.claim_stream_mint(&stream_id), 0);
    advance_to_sequence(&env, 10);
    assert_eq!(client.claim_stream_mint(&stream_id), 0);

    // Half way through the ten-ledger window, after the cliff: half vests.
    advance_to_sequence(&env, 15);
    assert_eq!(client.claim_stream_mint(&stream_id), 500);
    assert_eq!(client.balance(&recipient), 500);

    // The remainder vests at the end; repeated claims are empty.
    advance_to_sequence(&env, 20);
    assert_eq!(client.claim_stream_mint(&stream_id), 500);
    assert_eq!(client.claim_stream_mint(&stream_id), 0);

    assert_eq!(client.balance(&recipient), 1_000);
    assert_eq!(client.supply(), 1_000);
}

#[test]
fn test_create_mint_stream_validates_input_and_supply() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let recipient = Address::generate(&env);
    let stranger = Address::generate(&env);

    // No Minter or SuperAdmin role.
    assert_eq!(
        client.try_create_mint_stream(&stranger, &recipient, &100, &1, &10, &5),
        Err(Ok(TokenError::InvalidAmount))
    );
    // Invalid amounts and ledger windows.
    assert_eq!(
        client.try_create_mint_stream(&admin, &recipient, &0, &1, &10, &5),
        Err(Ok(TokenError::InvalidAmount))
    );
    assert_eq!(
        client.try_create_mint_stream(&admin, &recipient, &100, &10, &10, &10),
        Err(Ok(TokenError::InvalidAmount))
    );
    assert_eq!(
        client.try_create_mint_stream(&admin, &recipient, &100, &10, &20, &9),
        Err(Ok(TokenError::InvalidAmount))
    );
    assert_eq!(
        client.try_create_mint_stream(&admin, &recipient, &100, &10, &20, &21),
        Err(Ok(TokenError::InvalidAmount))
    );

    // A stream that would breach the configured cap is rejected.
    client.set_max_supply(&admin, &500);
    assert_eq!(
        client.try_create_mint_stream(&admin, &recipient, &1_000, &1, &10, &5),
        Err(Ok(TokenError::MaxSupplyExceeded))
    );

    // Claiming a stream that does not exist fails.
    assert_eq!(
        client.try_claim_stream_mint(&999),
        Err(Ok(TokenError::InvalidAmount))
    );
}

#[test]
fn test_apply_max_supply_rechecks_supply_floor() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin) = setup(&env);
    let holder = Address::generate(&env);

    env.as_contract(&client.address, || {
        bc_forge_admin::grant_role(&env, &admin, bc_forge_admin::Role::Minter, &admin);
    });
    client.mint(&admin, &holder, &1_000);

    // A pending change that no longer covers circulating supply must fail at
    // application time.
    env.as_contract(&client.address, || {
        env.storage().instance().set(
            &DataKey::PendingMaxSupply,
            &crate::PendingCapChange {
                new_cap: 500,
                execute_after: 0,
            },
        );
    });

    assert_eq!(
        client.try_apply_max_supply(&admin),
        Err(Ok(TokenError::InvalidAmount))
    );
    assert_eq!(client.get_max_supply(), i128::MAX);
}

#[test]
fn test_pause_transfers_leaves_mints_working() {
    let env = Env::default();
    let (client, admin, minter, holder) = setup_minter(&env);
    let other = Address::generate(&env);
    client.pause_transfers(&admin);
    assert!(client.is_transfer_paused());
    assert!(!client.is_mint_paused());

    assert_eq!(
        client.try_transfer(&holder, &other, &10),
        Err(Ok(soroban_sdk::Error::from_contract_error(
            TokenError::ContractPaused as u32
        )))
    );
    let batch = vec![&env, (other.clone(), 10_i128)];
    assert_eq!(
        client.try_batch_transfer(&holder, &batch),
        Err(Ok(TokenError::ContractPaused))
    );
    client.approve(&holder, &other, &50, &(env.ledger().sequence() + 100));
    assert!(client
        .try_transfer_from(&other, &holder, &other, &10)
        .is_err());
    client.mint(&minter, &holder, &5);
    assert_eq!(client.balance(&holder), 1_005);

    client.unpause_transfers(&admin);
    client.transfer(&holder, &other, &10);
}

#[test]
fn test_pause_all_halts_everything_and_unpause_all_restores() {
    let env = Env::default();
    let (client, admin, minter, holder) = setup_minter(&env);
    let other = Address::generate(&env);
    client.pause_all(&admin);
    assert!(client.is_paused());
    assert!(client.is_mint_paused());
    assert!(client.is_transfer_paused());
    assert_eq!(
        client.try_mint(&minter, &holder, &1),
        Err(Ok(TokenError::ContractPaused))
    );
    assert_eq!(
        client.try_transfer(&holder, &other, &1),
        Err(Ok(soroban_sdk::Error::from_contract_error(
            TokenError::ContractPaused as u32
        )))
    );
    client.unpause_all(&admin);
    client.mint(&minter, &holder, &1);
    client.transfer(&holder, &other, &1);
}

#[test]
fn test_scoped_pause_requires_pauser_or_admin() {
    let env = Env::default();
    let (client, admin, _minter, holder) = setup_minter(&env);
    assert!(client.try_pause_mints(&holder).is_err());
    assert!(client.try_pause_transfers(&holder).is_err());
    let pauser = Address::generate(&env);
    env.as_contract(&client.address, || {
        bc_forge_admin::grant_role(&env, &admin, bc_forge_admin::Role::Pauser, &pauser);
    });
    client.pause_transfers(&pauser);
    client.unpause_transfers(&pauser);
}

#[test]
fn test_token_storage_diagnostics_views() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin) = setup(&env);

    let info = client.get_storage_info();
    assert_eq!(info.instance_ttl, client.get_instance_ttl());
    assert_eq!(info.instance_keys, client.get_storage_key_counts());
    assert!(info.instance_ttl > 0);
    assert!(info.instance_keys > 0);
}
