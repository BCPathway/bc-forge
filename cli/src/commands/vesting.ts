// SPDX-License-Identifier: MIT
import { Command } from "commander";
import { VestingClient } from "@bc-forge/sdk";
import {
  accountAddress,
  integer,
  MAX_I128,
  MAX_U32,
  MAX_U64,
  operationalCommand,
  operationalConfig,
  operationalSigner,
  reportTransaction,
  writeJson,
} from "../utils/operational-command.js";

export function createVestingCommand(): Command {
  const root = new Command("vesting").description("Manage vesting schedules");

  root.addCommand(
    operationalCommand("create", "Create a vesting schedule", true)
      .requiredOption("--beneficiary <address>", "Beneficiary G-address")
      .requiredOption(
        "--amount <amount>",
        "Positive token amount in base units",
      )
      .requiredOption("--cliff <ledgers>", "Cliff ledger count")
      .requiredOption("--duration <ledgers>", "Duration ledger count")
      .option("--revocable", "Allow the schedule to be revoked", false)
      .action(async (opts, command: Command) => {
        const beneficiary = accountAddress(opts.beneficiary, "Beneficiary");
        const totalAmount = integer(opts.amount, "Amount", MAX_I128, 1n);
        const cliffLedgers = Number(integer(opts.cliff, "Cliff", MAX_U32));
        const durationLedgers = Number(
          integer(opts.duration, "Duration", MAX_U32, 1n),
        );
        if (cliffLedgers > durationLedgers)
          throw new Error("Cliff must not exceed duration");
        const { clientConfig } = operationalConfig("vesting", opts, command);
        const source = await operationalSigner(opts);
        const client = new VestingClient(clientConfig);
        reportTransaction(
          await client.createVesting(
            {
              beneficiary,
              totalAmount,
              cliffLedgers,
              durationLedgers,
              revocable: opts.revocable,
            },
            source,
          ),
        );
      }),
  );

  root.addCommand(
    operationalCommand("info", "List vesting schedules for a beneficiary")
      .requiredOption("--beneficiary <address>", "Beneficiary G-address")
      .action(async (opts, command: Command) => {
        const beneficiary = accountAddress(opts.beneficiary, "Beneficiary");
        const { clientConfig } = operationalConfig("vesting", opts, command);
        writeJson(
          await new VestingClient(clientConfig).getVestingInfo(beneficiary),
        );
      }),
  );

  root.addCommand(
    operationalCommand(
      "claim",
      "Release claimable tokens to the beneficiary",
      true,
    )
      .requiredOption(
        "--beneficiary <address>",
        "Beneficiary G-address (must sign)",
      )
      .action(async (opts, command: Command) => {
        const beneficiary = accountAddress(opts.beneficiary, "Beneficiary");
        const { clientConfig } = operationalConfig("vesting", opts, command);
        const source = await operationalSigner(opts);
        if (source.publicKey() !== beneficiary)
          throw new Error("The beneficiary must sign the claim");
        reportTransaction(
          await new VestingClient(clientConfig).release(beneficiary, source),
        );
      }),
  );

  root.addCommand(
    operationalCommand("revoke", "Revoke a revocable vesting schedule", true)
      .requiredOption("--schedule-id <id>", "Vesting schedule ID")
      .action(async (opts, command: Command) => {
        const scheduleId = integer(opts.scheduleId, "Schedule ID", MAX_U64);
        const { clientConfig } = operationalConfig("vesting", opts, command);
        const source = await operationalSigner(opts);
        reportTransaction(
          await new VestingClient(clientConfig).revoke(scheduleId, source),
        );
      }),
  );

  return root;
}
