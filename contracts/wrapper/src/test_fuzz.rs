// SPDX-License-Identifier: MIT

use crate::{math::VIRTUAL_OFFSET, WrapperContract, WrapperContractClient, WrapperError};
use proptest::prelude::*;
use proptest::test_runner::TestCaseResult;
use soroban_sdk::testutils::{Address as _, EnvTestConfig};
use soroban_sdk::token::{StellarAssetClient, TokenClient};
use soroban_sdk::{Address, Env, String};

const FUZZ_CASES: u32 = 10_000;
const MAX_STEPS: usize = 12;
const MAX_AMOUNT: i128 = 1_000_000_000_000;
const FUNDING: i128 = MAX_STEPS as i128 * MAX_AMOUNT;

#[derive(Clone, Copy, Debug)]
enum Withdrawal {
    Fraction(u16),
    All,
    Overdraw,
}

#[derive(Clone, Copy, Debug)]
enum Operation {
    Deposit(usize, i128),
    Withdraw(usize, Withdrawal),
    AccrueFees(i128),
}

fn amount() -> impl Strategy<Value = i128> {
    prop_oneof![Just(1), 0..=64i128, 65..=MAX_AMOUNT]
}

fn operation() -> impl Strategy<Value = Operation> {
    let withdrawal = prop_oneof![
        3 => (0..10_000u16).prop_map(Withdrawal::Fraction),
        2 => Just(Withdrawal::All),
        1 => Just(Withdrawal::Overdraw),
    ];
    prop_oneof![
        4 => (0..2usize, amount()).prop_map(|(user, amount)| Operation::Deposit(user, amount)),
        4 => (0..2usize, withdrawal).prop_map(|(user, request)| Operation::Withdraw(user, request)),
        2 => amount().prop_map(Operation::AccrueFees),
    ]
}

fn check_sequence(operations: &[Operation]) -> TestCaseResult {
    let env = Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let users = [Address::generate(&env), Address::generate(&env)];
    let fee_payer = Address::generate(&env);
    let token_id = env
        .register_stellar_asset_contract_v2(admin.clone())
        .address();
    let token = TokenClient::new(&env, &token_id);
    let issuer = StellarAssetClient::new(&env, &token_id);
    let wrapper_id = env.register(WrapperContract, ());
    let wrapper = WrapperContractClient::new(&env, &wrapper_id);
    wrapper.initialize(
        &admin,
        &token_id,
        &7,
        &String::from_str(&env, "Wrapped Token"),
        &String::from_str(&env, "WRAP"),
    );
    let expiry = env.ledger().sequence() + 1;
    for account in users.iter().chain(core::iter::once(&fee_payer)) {
        issuer.mint(account, &FUNDING);
        token.approve(account, &wrapper_id, &FUNDING, &expiry);
    }

    // Ghost balances are updated from the reference quotes, not contract outputs.
    // The total funding bound keeps all oracle cross-products within i128.
    let mut assets = 0;
    let mut shares = [0; 2];
    let mut balances = [FUNDING; 2];
    let mut fees = 0;
    for (step, &op) in operations.iter().enumerate() {
        let before_assets = assets + VIRTUAL_OFFSET;
        let before_shares = shares.iter().sum::<i128>() + VIRTUAL_OFFSET;
        match op {
            Operation::Deposit(user, amount) => {
                let minted = amount * before_shares / before_assets;
                let result = wrapper.try_deposit(&users[user], &amount);
                if minted == 0 {
                    prop_assert_eq!(
                        result,
                        Err(Ok(WrapperError::InvalidAmount)),
                        "step {}",
                        step
                    );
                } else {
                    prop_assert_eq!(result, Ok(Ok(minted)), "step {}", step);
                    assets += amount;
                    shares[user] += minted;
                    balances[user] -= amount;
                }
            }
            Operation::Withdraw(user, request) => {
                let amount = match request {
                    Withdrawal::Fraction(bps) => shares[user] * i128::from(bps) / 10_000,
                    Withdrawal::All => shares[user],
                    Withdrawal::Overdraw => shares[user] + 1,
                };
                let result = wrapper.try_withdraw(&users[user], &amount);
                if amount == 0 {
                    prop_assert_eq!(
                        result,
                        Err(Ok(WrapperError::InvalidAmount)),
                        "step {}",
                        step
                    );
                } else if amount > shares[user] {
                    prop_assert_eq!(
                        result,
                        Err(Ok(WrapperError::InsufficientBalance)),
                        "step {}",
                        step
                    );
                } else {
                    let paid = amount * before_assets / before_shares;
                    prop_assert_eq!(result, Ok(Ok(paid)), "step {}", step);
                    assets -= paid;
                    shares[user] -= amount;
                    balances[user] += paid;
                }
            }
            Operation::AccrueFees(amount) => {
                // Collected fees enter the wrapper as asset-only rewards;
                // VaultState's fee fields are configuration, not an accrual path.
                let result = wrapper.try_distribute_rewards(&fee_payer, &amount);
                if amount == 0 {
                    prop_assert_eq!(
                        result,
                        Err(Ok(WrapperError::InvalidAmount)),
                        "step {}",
                        step
                    );
                } else {
                    prop_assert_eq!(result, Ok(Ok(())), "step {}", step);
                    assets += amount;
                    fees += amount;
                }
            }
        }

        let reserves = wrapper.total_assets();
        let supply = wrapper.supply();
        prop_assert_eq!(reserves, assets, "reserves at step {}", step);
        prop_assert_eq!(
            supply,
            shares.iter().sum::<i128>(),
            "supply at step {}",
            step
        );
        prop_assert_eq!(wrapper.pending_rewards(), fees, "rewards at step {}", step);
        prop_assert_eq!(
            token.balance(&fee_payer),
            FUNDING - fees,
            "fee payer at step {}",
            step
        );
        for (i, user) in users.iter().enumerate() {
            prop_assert_eq!(
                wrapper.share_balance(user),
                shares[i],
                "user {} shares at step {}",
                i,
                step
            );
            prop_assert_eq!(
                token.balance(user),
                balances[i],
                "user {} assets at step {}",
                i,
                step
            );
        }

        let rate_numerator = reserves + VIRTUAL_OFFSET;
        let rate_denominator = supply + VIRTUAL_OFFSET;
        if supply > 0 {
            prop_assert_eq!(
                wrapper.try_calculate_share_price(),
                Ok(Ok(rate_numerator / rate_denominator)),
                "quoted price at step {}",
                step
            );
        }
        // Check real-share backing and non-dilution at the exact virtual-offset
        // rate. A floored per-share price could hide fractional losses.
        prop_assert!(
            reserves * rate_denominator >= supply * rate_numerator,
            "unbacked shares at step {}",
            step
        );
        prop_assert!(
            rate_numerator * before_shares >= before_assets * rate_denominator,
            "dilution at step {}",
            step
        );
    }
    Ok(())
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(FUZZ_CASES))]

    #[test]
    fn vault_sequences_preserve_share_backing(operations in prop::collection::vec(operation(), 3..=MAX_STEPS)) {
        check_sequence(&operations)?;
    }
}

#[test]
fn vault_rounding_and_zero_share_rollback() -> TestCaseResult {
    check_sequence(&[
        Operation::Deposit(0, 100),
        Operation::AccrueFees(1),
        Operation::Deposit(1, 1),
        Operation::Deposit(1, 2),
        Operation::Withdraw(1, Withdrawal::All),
        Operation::Withdraw(0, Withdrawal::All),
    ])
}
