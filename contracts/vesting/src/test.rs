// SPDX-License-Identifier: MIT
use bc_forge_token::{BcForgeToken, BcForgeTokenClient};
use soroban_sdk::testutils::{Address as _, Events as _, Ledger as _};
use soroban_sdk::{symbol_short, vec, Address, Env, Error, IntoVal, String, Symbol, Vec};

use crate::{VestingContract, VestingContractClient, VestingError, VestingScheduleInput};

fn setup(
    env: &Env,
) -> (
    BcForgeTokenClient<'_>,
    VestingContractClient<'_>,
    Address,
    Address,
    Address,
) {
    let admin = Address::generate(env);
    let beneficiary = Address::generate(env);

    let token_id = env.register(BcForgeToken, ());
    let token = BcForgeTokenClient::new(env, &token_id);
    token.initialize(
        &admin,
        &7,
        &String::from_str(env, "bc-forge Token"),
        &String::from_str(env, "SFG"),
    );

    let vesting_id = env.register(VestingContract, ());
    let vesting = VestingContractClient::new(env, &vesting_id);
    vesting.initialize(&admin, &token_id);
    // The vesting contract mints from the token on create_vesting; #1327
    // requires an explicit allowance for that minter.
    token.set_minter_allowance(&admin, &vesting_id, &i128::MAX);
    // Ownership transfer runs through the #914 privilege timelock.
    token.propose_privilege_action(
        &admin,
        &bc_forge_admin::PrivilegeAction::TransferOwnership(vesting_id.clone()),
    );
    let mut info = env.ledger().get();
    info.timestamp += 24 * 60 * 60;
    env.ledger().set(info);
    token.transfer_ownership(&vesting_id);

    (token, vesting, admin, beneficiary, vesting_id)
}

#[test]
fn test_create_vesting_mints_into_contract_and_emits_events() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_sequence_number(10);
    let (token, vesting, _admin, beneficiary, vesting_id) = setup(&env);

    let schedule_id = vesting.create_vesting(&beneficiary, &1_000, &5, &20, &true);
    let info = vesting.get_vesting_info(&beneficiary);

    assert_eq!(schedule_id, 0);
    assert_eq!(token.balance(&vesting_id), 1_000);
    assert_eq!(info.len(), 1);
    assert_eq!(info.get(0).unwrap().claimable_amount, 0);
}

fn batch_input(beneficiary: &Address, total_amount: i128) -> VestingScheduleInput {
    VestingScheduleInput {
        beneficiary: beneficiary.clone(),
        total_amount,
        cliff_ledgers: 5,
        duration_ledgers: 20,
        revocable: true,
    }
}

#[test]
fn test_create_vesting_batch_funds_and_indexes_schedules_in_order() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_sequence_number(10);
    let (token, vesting, admin, beneficiary, vesting_id) = setup(&env);
    let other = Address::generate(&env);
    let first = vesting.create_vesting(&beneficiary, &50, &5, &5, &false);
    let inputs = vec![
        &env,
        batch_input(&beneficiary, 100),
        batch_input(&other, 200),
        batch_input(&beneficiary, 300),
        batch_input(&other, 400),
        VestingScheduleInput {
            revocable: false,
            ..batch_input(&beneficiary, 500)
        },
    ];

    let ids = vesting.create_vesting_batch(&admin, &inputs);
    let events = env.events().all();
    assert_eq!(
        ids,
        vec![&env, first + 1, first + 2, first + 3, first + 4, first + 5]
    );
    assert_eq!(token.balance(&vesting_id), 1550);
    for (id, input) in ids.iter().zip(inputs.iter()) {
        let schedule = vesting.get_schedule(&id);
        assert_eq!(schedule.beneficiary, input.beneficiary);
        assert_eq!(schedule.total_amount, input.total_amount);
        assert_eq!((schedule.cliff_ledger, schedule.end_ledger), (15, 30));
        assert_eq!(schedule.released_amount, 0);
        assert_eq!(schedule.revocable, input.revocable);
        assert!(events.contains(&(
            vesting_id.clone(),
            (symbol_short!("v_create"),).into_val(&env),
            (
                id,
                input.beneficiary,
                input.total_amount,
                15u32,
                30u32,
                input.revocable
            )
                .into_val(&env),
        )));
    }
    let info = vesting.get_vesting_info(&beneficiary);
    assert_eq!(info.len(), 4);
    assert_eq!(info.get(2).unwrap().schedule_id, first + 3);
    assert_eq!(info.get(2).unwrap().start_ledger, 10);
    assert_eq!(vesting.get_vesting_info(&other).len(), 2);
}

#[test]
fn test_create_vesting_batch_bounds() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, vesting, admin, beneficiary, vesting_id) = setup(&env);
    let mut inputs = Vec::new(&env);
    assert_eq!(
        vesting.try_create_vesting_batch(&admin, &inputs),
        Err(Ok(VestingError::BatchEmpty))
    );
    for _ in 0..50 {
        inputs.push_back(batch_input(&Address::generate(&env), 1));
    }
    let ids = vesting.create_vesting_batch(&admin, &inputs);
    assert_eq!(
        (ids.len(), ids.first(), ids.last()),
        (50, Some(0), Some(49))
    );

    inputs.push_back(batch_input(&beneficiary, 1));
    assert_eq!(
        vesting.try_create_vesting_batch(&admin, &inputs),
        Err(Ok(VestingError::BatchTooLarge))
    );
    assert_eq!(token.balance(&vesting_id), 50);
    assert_eq!(
        vesting.try_get_schedule(&50),
        Err(Ok(VestingError::ScheduleNotFound))
    );
}

#[test]
fn test_create_vesting_batch_rolls_back_invalid_later_entries() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_sequence_number(10);
    let (token, vesting, admin, beneficiary, vesting_id) = setup(&env);
    let valid = batch_input(&beneficiary, 100);

    for (invalid, error) in [
        (batch_input(&beneficiary, 0), VestingError::InvalidAmount),
        (
            batch_input(&beneficiary, i128::MAX),
            VestingError::InvalidAmount,
        ),
        (
            VestingScheduleInput {
                duration_ledgers: 5,
                ..valid.clone()
            },
            VestingError::CliffAfterEnd,
        ),
        (
            VestingScheduleInput {
                duration_ledgers: u32::MAX,
                ..valid.clone()
            },
            VestingError::InvalidDuration,
        ),
    ] {
        assert_eq!(
            vesting.try_create_vesting_batch(&admin, &vec![&env, valid.clone(), invalid]),
            Err(Ok(error))
        );
        assert_eq!(
            vesting.try_get_schedule(&0),
            Err(Ok(VestingError::ScheduleNotFound))
        );
        assert!(vesting.get_vesting_info(&beneficiary).is_empty());
        assert_eq!(token.balance(&vesting_id), 0);
    }
    assert_eq!(
        vesting.create_vesting_batch(&admin, &vec![&env, valid]),
        vec![&env, 0]
    );
}

#[test]
fn test_create_vesting_batch_requires_admin_role_and_auth() {
    let env = Env::default();
    env.mock_all_auths();
    let (_, vesting, admin, beneficiary, vesting_id) = setup(&env);
    let inputs = vec![&env, batch_input(&beneficiary, 100)];
    let unauthorized =
        Error::from_contract_error(bc_forge_admin::AdminError::UnauthorizedRole as u32);
    assert_eq!(
        env.try_invoke_contract::<Vec<u64>, Error>(
            &vesting_id,
            &Symbol::new(&env, "create_vesting_batch"),
            (&beneficiary, inputs.clone()).into_val(&env),
        ),
        Err(Ok(unauthorized))
    );

    env.mock_auths(&[]);
    assert!(vesting.try_create_vesting_batch(&admin, &inputs).is_err());
    assert_eq!(
        vesting.try_get_schedule(&0),
        Err(Ok(VestingError::ScheduleNotFound))
    );
}

#[test]
fn test_pause_blocks_both_claim_paths_until_authorized_unpause() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_sequence_number(10);
    let (token, vesting, admin, beneficiary, vesting_id) = setup(&env);
    let pauser = Address::generate(&env);
    let delegate = Address::generate(&env);
    let second_beneficiary = Address::generate(&env);
    env.as_contract(&vesting_id, || {
        bc_forge_admin::grant_role(&env, &admin, bc_forge_admin::Role::Pauser, &pauser);
    });
    vesting.authorize_claimer(&second_beneficiary, &delegate, &true);
    let direct = vesting.create_vesting(&beneficiary, &100, &5, &20, &false);
    let delegated = vesting.create_vesting(&second_beneficiary, &200, &5, &20, &false);
    env.ledger().set_sequence_number(30);

    assert!(!vesting.is_paused());
    let unauthorized =
        Error::from_contract_error(bc_forge_admin::AdminError::UnauthorizedRole as u32);
    assert_eq!(
        env.try_invoke_contract::<(), Error>(
            &vesting_id,
            &symbol_short!("pause"),
            (&delegate,).into_val(&env),
        ),
        Err(Ok(unauthorized))
    );
    env.mock_auths(&[]);
    assert!(vesting.try_pause(&pauser).is_err());
    env.mock_all_auths();
    vesting.pause(&pauser);
    assert!(vesting.is_paused());
    assert_eq!(
        env.try_invoke_contract::<(), Error>(
            &vesting_id,
            &symbol_short!("unpause"),
            (&delegate,).into_val(&env),
        ),
        Err(Ok(unauthorized))
    );
    assert_eq!(
        vesting.try_release(&beneficiary),
        Err(Ok(VestingError::ContractPaused))
    );
    assert_eq!(
        vesting.try_claim_on_behalf_of(&delegate, &second_beneficiary),
        Err(Ok(VestingError::ContractPaused))
    );
    assert_eq!(token.balance(&vesting_id), 300);
    assert_eq!(vesting.get_schedule(&direct).released_amount, 0);
    assert_eq!(vesting.get_schedule(&delegated).released_amount, 0);

    vesting.unpause(&pauser);
    assert!(!vesting.is_paused());
    assert_eq!(vesting.release(&beneficiary), 100);
    assert_eq!(
        vesting.claim_on_behalf_of(&delegate, &second_beneficiary),
        200
    );
    assert_eq!(token.balance(&beneficiary), 100);
    assert_eq!(token.balance(&second_beneficiary), 200);
}

#[test]
fn test_release_respects_cliff_linear_vesting_and_prevents_double_release() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_sequence_number(10);
    let (token, vesting, _admin, beneficiary, vesting_id) = setup(&env);

    vesting.create_vesting(&beneficiary, &1_000, &5, &20, &true);

    env.ledger().set_sequence_number(14);
    assert_eq!(vesting.release(&beneficiary), 0);
    assert_eq!(token.balance(&beneficiary), 0);

    env.ledger().set_sequence_number(15);
    assert_eq!(vesting.release(&beneficiary), 250);
    assert_eq!(token.balance(&beneficiary), 250);
    assert_eq!(token.balance(&vesting_id), 750);

    assert_eq!(vesting.release(&beneficiary), 0);
    assert_eq!(token.balance(&beneficiary), 250);

    env.ledger().set_sequence_number(20);
    assert_eq!(vesting.release(&beneficiary), 250);
    assert_eq!(token.balance(&beneficiary), 500);

    env.ledger().set_sequence_number(30);
    assert_eq!(vesting.release(&beneficiary), 500);
    assert_eq!(token.balance(&beneficiary), 1_000);
    assert_eq!(token.balance(&vesting_id), 0);
}

#[test]
fn test_revoke_returns_only_unvested_tokens() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_sequence_number(10);
    let (token, vesting, admin, beneficiary, vesting_id) = setup(&env);

    let schedule_id = vesting.create_vesting(&beneficiary, &1_000, &5, &20, &true);

    env.ledger().set_sequence_number(16);
    assert_eq!(vesting.release(&beneficiary), 300);
    assert_eq!(token.balance(&beneficiary), 300);

    env.ledger().set_sequence_number(18);
    assert_eq!(vesting.revoke(&schedule_id), 600);
    assert_eq!(token.balance(&admin), 600);
    assert_eq!(token.balance(&vesting_id), 100);

    env.ledger().set_sequence_number(25);
    let info = vesting.get_vesting_info(&beneficiary);
    assert_eq!(info.get(0).unwrap().claimable_amount, 100);
    assert!(info.get(0).unwrap().revoked);
    assert_eq!(vesting.release(&beneficiary), 100);
    assert_eq!(token.balance(&beneficiary), 400);
    assert_eq!(token.balance(&vesting_id), 0);
}

#[test]
fn test_irrevocable_schedule_cannot_be_revoked() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_sequence_number(10);
    let (_token, vesting, _admin, beneficiary, _vesting_id) = setup(&env);

    let schedule_id = vesting.create_vesting(&beneficiary, &1_000, &5, &20, &false);

    assert_eq!(
        vesting.try_revoke(&schedule_id),
        Err(Ok(VestingError::NotRevocable))
    );
}

#[test]
fn test_multiple_schedules_per_beneficiary_release_together() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_sequence_number(10);
    let (token, vesting, _admin, beneficiary, vesting_id) = setup(&env);

    vesting.create_vesting(&beneficiary, &1_000, &5, &20, &true);
    vesting.create_vesting(&beneficiary, &500, &0, &10, &true);

    env.ledger().set_sequence_number(20);
    let info = vesting.get_vesting_info(&beneficiary);
    assert_eq!(info.len(), 2);
    assert_eq!(info.get(0).unwrap().claimable_amount, 500);
    assert_eq!(info.get(1).unwrap().claimable_amount, 500);

    assert_eq!(vesting.release(&beneficiary), 1_000);
    assert_eq!(token.balance(&beneficiary), 1_000);
    assert_eq!(token.balance(&vesting_id), 500);
}

// ── initialize deployer check ────────────────────────────────────────────

#[test]
fn test_initialize_succeeds_for_deployer() {
    let env = Env::default();
    env.mock_all_auths();

    let admin = Address::generate(&env);
    let token_id = env.register(BcForgeToken, ());
    let token = BcForgeTokenClient::new(&env, &token_id);
    token.initialize(
        &admin,
        &7,
        &String::from_str(&env, "Test Token"),
        &String::from_str(&env, "TST"),
    );

    let vesting_id = env.register(VestingContract, ());
    let vesting = VestingContractClient::new(&env, &vesting_id);

    let result = vesting.try_initialize(&admin, &token_id);
    assert_eq!(result, Ok(Ok(())));
}

#[test]
#[should_panic]
fn test_initialize_fails_for_non_deployer() {
    let env = Env::default();
    // Don't mock_all_auths - only deployer can authorize

    let admin = Address::generate(&env);
    let token_id = env.register(BcForgeToken, ());
    let token = BcForgeTokenClient::new(&env, &token_id);
    token.initialize(
        &admin,
        &7,
        &String::from_str(&env, "Test Token"),
        &String::from_str(&env, "TST"),
    );

    let vesting_id = env.register(VestingContract, ());
    let vesting = VestingContractClient::new(&env, &vesting_id);
    let non_deployer = Address::generate(&env);

    env.as_contract(&vesting_id, || {
        non_deployer.require_auth();
        vesting.initialize(&admin, &token_id);
    });
}

#[test]
fn test_initialize_fails_on_double_init() {
    let env = Env::default();
    env.mock_all_auths();

    let admin = Address::generate(&env);
    let admin2 = Address::generate(&env);
    let token_id = env.register(BcForgeToken, ());
    let token = BcForgeTokenClient::new(&env, &token_id);
    token.initialize(
        &admin,
        &7,
        &String::from_str(&env, "Test Token"),
        &String::from_str(&env, "TST"),
    );

    let vesting_id = env.register(VestingContract, ());
    let vesting = VestingContractClient::new(&env, &vesting_id);

    // First initialize succeeds
    vesting.initialize(&admin, &token_id);

    // Second initialize fails with AlreadyInitialized
    assert_eq!(
        vesting.try_initialize(&admin2, &token_id),
        Err(Ok(VestingError::AlreadyInitialized))
    );
}

#[soroban_sdk::contract]
pub struct ReenteringVestingTokenContract;

#[soroban_sdk::contractimpl]
impl ReenteringVestingTokenContract {
    pub fn mint(_env: Env, _admin: Address, _to: Address, _amount: i128) {}

    pub fn transfer(env: Env, _from: Address, _to: Address, _amount: i128) {
        let vesting_id = env
            .storage()
            .instance()
            .get::<_, Address>(&soroban_sdk::Symbol::new(&env, "vesting"))
            .unwrap();
        let beneficiary = env
            .storage()
            .instance()
            .get::<_, Address>(&soroban_sdk::Symbol::new(&env, "ben"))
            .unwrap();

        let vesting_client = VestingContractClient::new(&env, &vesting_id);
        vesting_client.release(&beneficiary);
    }
}

#[test]
fn test_reentrancy_on_vesting_release_reverts() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_sequence_number(10);

    let admin = Address::generate(&env);
    let beneficiary = Address::generate(&env);

    let token_id = env.register(ReenteringVestingTokenContract, ());

    let vesting_id = env.register(VestingContract, ());
    let vesting = VestingContractClient::new(&env, &vesting_id);
    vesting.initialize(&admin, &token_id);

    env.as_contract(&token_id, || {
        env.storage()
            .instance()
            .set(&soroban_sdk::Symbol::new(&env, "vesting"), &vesting_id);
        env.storage()
            .instance()
            .set(&soroban_sdk::Symbol::new(&env, "ben"), &beneficiary);
    });

    vesting.create_vesting(&beneficiary, &1_000, &5, &20, &true);

    env.ledger().set_sequence_number(15);
    let result = vesting.try_release(&beneficiary);
    assert!(result.is_err());
}
#[test]
fn test_transfer_beneficiary_success_by_holder() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_sequence_number(10);
    let (token, vesting, _admin, beneficiary, _vid) = setup(&env);
    let new_b = Address::generate(&env);
    let id = vesting.create_vesting(&beneficiary, &1_000, &0, &100, &false);

    vesting.transfer_beneficiary(&beneficiary, &id, &new_b);
    assert_eq!(vesting.get_vesting_info(&beneficiary).len(), 0);
    assert_eq!(vesting.get_vesting_info(&new_b).len(), 1);

    env.ledger().set_sequence_number(110);
    assert_eq!(vesting.release(&new_b), 1_000);
    assert_eq!(token.balance(&new_b), 1_000);
}

#[test]
fn test_transfer_beneficiary_success_by_superadmin() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_sequence_number(10);
    let (_token, vesting, admin, beneficiary, _vid) = setup(&env);
    let new_b = Address::generate(&env);
    let id = vesting.create_vesting(&beneficiary, &1_000, &0, &100, &true);

    vesting.transfer_beneficiary(&admin, &id, &new_b);
    assert_eq!(vesting.get_vesting_info(&new_b).len(), 1);
    assert_eq!(vesting.get_vesting_info(&beneficiary).len(), 0);
}

#[test]
fn test_transfer_beneficiary_unauthorized_reverts() {
    let env = Env::default();
    env.mock_all_auths();
    let (_token, vesting, _admin, beneficiary, _vid) = setup(&env);
    let id = vesting.create_vesting(&beneficiary, &1_000, &0, &100, &true);
    let stranger = Address::generate(&env);
    let new_b = Address::generate(&env);

    let res = vesting.try_transfer_beneficiary(&stranger, &id, &new_b);
    assert_eq!(res, Err(Ok(VestingError::UnauthorizedBeneficiaryTransfer)));
}

#[test]
fn test_transfer_beneficiary_same_address_reverts() {
    let env = Env::default();
    env.mock_all_auths();
    let (_token, vesting, _admin, beneficiary, _vid) = setup(&env);
    let id = vesting.create_vesting(&beneficiary, &1_000, &0, &100, &true);
    let res = vesting.try_transfer_beneficiary(&beneficiary, &id, &beneficiary);
    assert_eq!(res, Err(Ok(VestingError::BeneficiaryAlreadySet)));
}

#[test]
fn test_transfer_beneficiary_old_holder_cannot_claim() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_sequence_number(10);
    let (token, vesting, _admin, beneficiary, _vid) = setup(&env);
    let new_b = Address::generate(&env);
    let id = vesting.create_vesting(&beneficiary, &1_000, &0, &100, &false);
    vesting.transfer_beneficiary(&beneficiary, &id, &new_b);

    env.ledger().set_sequence_number(110);
    assert_eq!(vesting.release(&beneficiary), 0);
    assert_eq!(token.balance(&beneficiary), 0);
}

// ── revoke_vesting_batch (#1458) ──────────────────────────────────────────

#[test]
fn test_revoke_vesting_batch_refunds_all_unvested_tokens() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_sequence_number(10);
    let (token, vesting, admin, beneficiary, vesting_id) = setup(&env);

    let mut ids = soroban_sdk::vec![&env];
    let mut expected_refund = 0i128;
    for i in 1..=5 {
        // Revoked before the cliff (ledger 15), so nothing has vested yet and
        // the full grant must flow back to the treasury.
        let amount = i128::from(i) * 1_000;
        ids.push_back(vesting.create_vesting(&beneficiary, &amount, &5, &20, &true));
        expected_refund += amount;
    }

    let revoked = vesting.revoke_vesting_batch(&ids);
    assert_eq!(revoked, ids);
    assert_eq!(token.balance(&admin), expected_refund);
    assert_eq!(token.balance(&vesting_id), 0);

    // Single revoke stays backward-compatible and sees the batch's writes.
    assert_eq!(
        vesting.try_revoke(&0),
        Err(Ok(VestingError::AlreadyRevoked))
    );
}

#[test]
fn test_revoke_vesting_batch_skips_non_revocable_schedules() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_sequence_number(10);
    let (token, vesting, admin, beneficiary, vesting_id) = setup(&env);

    // Even ids are revocable, odd ids are not.
    for i in 0..5 {
        vesting.create_vesting(&beneficiary, &1_000, &5, &20, &(i % 2 == 0));
    }
    let all_ids = soroban_sdk::vec![&env, 0, 1, 2, 3, 4];

    // At ledger 16, 6 of 20 ledgers have elapsed: 300 vested, 700 unvested
    // per revocable schedule.
    env.ledger().set_sequence_number(16);
    let revoked = vesting.revoke_vesting_batch(&all_ids);

    assert_eq!(revoked, soroban_sdk::vec![&env, 0, 2, 4]);
    assert_eq!(token.balance(&admin), 3 * 700);
    assert_eq!(token.balance(&vesting_id), 2 * 1_000 + 3 * 300);

    let info = vesting.get_vesting_info(&beneficiary);
    assert!(info.get(0).unwrap().revoked);
    assert!(!info.get(1).unwrap().revoked);
    assert!(info.get(2).unwrap().revoked);
    assert!(!info.get(3).unwrap().revoked);
    assert!(info.get(4).unwrap().revoked);

    // A missing id is skipped just like a non-revocable one.
    assert_eq!(
        vesting.revoke_vesting_batch(&soroban_sdk::vec![&env, 99]),
        soroban_sdk::vec![&env]
    );
}

#[test]
fn test_revoke_vesting_batch_requires_admin() {
    let env = Env::default();
    env.mock_all_auths();
    let (_token, vesting, _admin, beneficiary, _vesting_id) = setup(&env);
    let id = vesting.create_vesting(&beneficiary, &1_000, &0, &20, &true);

    // Drop the blanket auths so the stored admin address cannot authorize.
    env.mock_auths(&[]);
    assert!(vesting
        .try_revoke_vesting_batch(&soroban_sdk::vec![&env, id])
        .is_err());
}

// ── rescue_tokens (#1459) ─────────────────────────────────────────────────

fn setup_foreign_token<'a>(
    env: &'a Env,
    vesting_id: &Address,
    amount: i128,
) -> (BcForgeTokenClient<'a>, Address) {
    let foreign_id = env.register(BcForgeToken, ());
    let foreign = BcForgeTokenClient::new(env, &foreign_id);
    let foreign_admin = Address::generate(env);
    foreign.initialize(
        &foreign_admin,
        &7,
        &String::from_str(env, "Foreign Token"),
        &String::from_str(env, "FRG"),
    );
    foreign.set_minter_allowance(&foreign_admin, &foreign_admin, &i128::MAX);
    foreign.mint(&foreign_admin, vesting_id, &amount);
    (foreign, foreign_id)
}

#[test]
fn test_rescue_tokens_recovers_foreign_token() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_sequence_number(10);
    let (token, vesting, _admin, _beneficiary, vesting_id) = setup(&env);
    let (foreign, foreign_id) = setup_foreign_token(&env, &vesting_id, 5_000);
    let recovery = Address::generate(&env);

    vesting.rescue_tokens(&foreign_id, &recovery, &2_000);

    assert_eq!(foreign.balance(&recovery), 2_000);
    assert_eq!(foreign.balance(&vesting_id), 3_000);
    // The vesting escrow itself is untouched.
    assert_eq!(token.balance(&vesting_id), 0);
}

#[test]
fn test_rescue_tokens_rejects_vesting_token_and_invalid_amounts() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_sequence_number(10);
    let (token, vesting, _admin, beneficiary, vesting_id) = setup(&env);
    vesting.create_vesting(&beneficiary, &1_000, &5, &20, &true);
    let (foreign, foreign_id) = setup_foreign_token(&env, &vesting_id, 5_000);
    let recovery = Address::generate(&env);

    assert_eq!(
        vesting.try_rescue_tokens(&token.address, &recovery, &100),
        Err(Ok(VestingError::CannotRescueVestingToken))
    );
    assert_eq!(token.balance(&vesting_id), 1_000);

    assert_eq!(
        vesting.try_rescue_tokens(&foreign_id, &recovery, &0),
        Err(Ok(VestingError::InvalidAmount))
    );
    assert_eq!(
        vesting.try_rescue_tokens(&foreign_id, &recovery, &-1),
        Err(Ok(VestingError::InvalidAmount))
    );
    assert_eq!(foreign.balance(&vesting_id), 5_000);
    assert_eq!(foreign.balance(&recovery), 0);
}

#[test]
fn test_rescue_tokens_requires_admin() {
    let env = Env::default();
    env.mock_all_auths();
    let (_token, vesting, _admin, _beneficiary, vesting_id) = setup(&env);
    let (foreign, foreign_id) = setup_foreign_token(&env, &vesting_id, 5_000);
    let recovery = Address::generate(&env);

    env.mock_auths(&[]);
    assert!(vesting
        .try_rescue_tokens(&foreign_id, &recovery, &5_000)
        .is_err());
    assert_eq!(foreign.balance(&vesting_id), 5_000);
    assert_eq!(foreign.balance(&recovery), 0);
}

// ── #1462: direct schedule lookup ─────────────────────────────────────────

#[test]
fn test_get_schedule_returns_schedule_by_id() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_sequence_number(10);
    let (_token, vesting, _admin, beneficiary, _vesting_id) = setup(&env);

    let schedule_id = vesting.create_vesting(&beneficiary, &1_000, &5, &20, &true);
    let schedule = vesting.get_schedule(&schedule_id);

    assert_eq!(schedule.beneficiary, beneficiary);
    assert_eq!(schedule.total_amount, 1_000);
    assert_eq!(schedule.cliff_ledger, 15);
    assert_eq!(schedule.end_ledger, 30);
    assert_eq!(schedule.released_amount, 0);
    assert!(schedule.revocable);
}

#[test]
fn test_get_schedule_rejects_unknown_id() {
    let env = Env::default();
    env.mock_all_auths();
    let (_token, vesting, _admin, _beneficiary, _vesting_id) = setup(&env);

    assert_eq!(
        vesting.try_get_schedule(&99u64),
        Err(Ok(VestingError::ScheduleNotFound))
    );
}

// ── #1460: schedule top-up ────────────────────────────────────────────────

#[test]
fn test_top_up_schedule_increases_total_without_touching_released() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_sequence_number(10);
    let (token, vesting, admin, beneficiary, vesting_id) = setup(&env);

    let schedule_id = vesting.create_vesting(&beneficiary, &1_000, &5, &20, &true);
    // The vesting contract owns the token after setup; mint extra funds to
    // the admin so it can pay for the top-up.
    token.mint(&vesting_id, &admin, &500);

    env.ledger().set_sequence_number(15);
    assert_eq!(vesting.release(&beneficiary), 250);

    vesting.top_up_schedule(&schedule_id, &500, &None);

    let schedule = vesting.get_schedule(&schedule_id);
    assert_eq!(schedule.total_amount, 1_500);
    assert_eq!(schedule.released_amount, 250);
    assert_eq!(schedule.end_ledger, 30);
    assert_eq!(token.balance(&admin), 0);
    assert_eq!(token.balance(&vesting_id), 1_250);

    // The linear curve recalculates from the new total: 1_500 * 10/20 = 750
    // vested at ledger 20, minus the 250 already released.
    env.ledger().set_sequence_number(20);
    assert_eq!(vesting.release(&beneficiary), 500);
    assert_eq!(token.balance(&beneficiary), 750);
    assert_eq!(token.balance(&vesting_id), 750);
}

#[test]
fn test_top_up_schedule_can_extend_but_not_shorten_timeline() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_sequence_number(10);
    let (token, vesting, admin, beneficiary, vesting_id) = setup(&env);

    let schedule_id = vesting.create_vesting(&beneficiary, &1_000, &5, &20, &true);
    token.mint(&vesting_id, &admin, &1_000);

    vesting.top_up_schedule(&schedule_id, &500, &Some(40));
    assert_eq!(vesting.get_schedule(&schedule_id).end_ledger, 40);
    assert_eq!(vesting.get_schedule(&schedule_id).total_amount, 1_500);

    vesting.top_up_schedule(&schedule_id, &500, &Some(25));
    assert_eq!(vesting.get_schedule(&schedule_id).end_ledger, 40);
    assert_eq!(vesting.get_schedule(&schedule_id).total_amount, 2_000);
}

#[test]
fn test_top_up_schedule_validates_amount_and_schedule() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_sequence_number(10);
    let (_token, vesting, _admin, beneficiary, _vesting_id) = setup(&env);
    let schedule_id = vesting.create_vesting(&beneficiary, &1_000, &5, &20, &true);

    assert_eq!(
        vesting.try_top_up_schedule(&schedule_id, &0, &None),
        Err(Ok(VestingError::InvalidAmount))
    );
    assert_eq!(
        vesting.try_top_up_schedule(&99u64, &100, &None),
        Err(Ok(VestingError::ScheduleNotFound))
    );
}
