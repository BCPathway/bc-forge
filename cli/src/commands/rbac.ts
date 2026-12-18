// SPDX-License-Identifier: MIT
import { Command, Option } from "commander";
import { Address, xdr } from "@stellar/stellar-sdk";
import { BcForgeTokenClient, type generatedToken } from "@bc-forge/sdk";
import {
  accountAddress,
  operationalCommand,
  operationalConfig,
  operationalSigner,
  reportTransaction,
  submitOperation,
  writeJson,
} from "../utils/operational-command.js";

const roleFields = {
  Admin: "isAdmin",
  SuperAdmin: "isSuperAdmin",
  Minter: "isMinter",
  Pauser: "isPauser",
  Compliance: "isCompliance",
} as const satisfies Record<generatedToken.Role["tag"], string>;

type Role = keyof typeof roleFields;
const roles = Object.keys(roleFields) as Role[];

function parseRole(value: string): Role {
  const role = roles.find(
    (candidate) => candidate.toLowerCase() === value.toLowerCase(),
  );
  if (!role)
    throw new Error(`Unknown role "${value}". Expected ${roles.join(", ")}`);
  return role;
}

async function hasRole(
  client: BcForgeTokenClient,
  role: Role,
  address: string,
) {
  const { result } = await client.has_role({
    role: { tag: role, values: undefined },
    address,
  });
  if (typeof result !== "boolean") {
    throw new Error("Role query returned no boolean result");
  }
  return result;
}

export function createRbacCommand(): Command {
  const root = new Command("rbac").description(
    "Manage role-based access control",
  );

  for (const action of ["grant", "revoke"] as const) {
    root.addCommand(
      operationalCommand(action, `${action} a role for an account`, true)
        .argument("<role>", "Role name")
        .argument("<address>", "Stellar G-address")
        .addOption(
          new Option("--secret-key <key>", "Alias for --source").conflicts(
            "source",
          ),
        )
        .action(
          async (role: string, address: string, opts, command: Command) => {
            const target = accountAddress(address, "Role target");
            const resolvedRole = parseRole(role);
            const { clientConfig } = operationalConfig("admin", opts, command);
            const source = await operationalSigner(opts);
            const method = action === "grant" ? "grant_role" : "revoke_role";
            // The contracttype union expects a vector, not the SDK role helpers' bare symbol.
            const args = [
              new Address(source.publicKey()).toScVal(),
              xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(resolvedRole)]),
              new Address(target).toScVal(),
            ];
            reportTransaction(
              await submitOperation(clientConfig, method, args, source),
            );
          },
        ),
    );
  }

  root.addCommand(
    operationalCommand("has-role", "Check whether an account holds a role")
      .argument("<role>", "Role name")
      .argument("<address>", "Stellar G-address")
      .action(async (role: string, address: string, opts, command: Command) => {
        const target = accountAddress(address, "Role target");
        const resolvedRole = parseRole(role);
        const { clientConfig } = operationalConfig("admin", opts, command);
        const client = new BcForgeTokenClient(clientConfig);
        writeJson(await hasRole(client, resolvedRole, target));
      }),
  );

  root.addCommand(
    operationalCommand("list", "Show the effective roles of an account")
      .argument("<address>", "Stellar G-address")
      .action(async (address: string, opts, command: Command) => {
        const target = accountAddress(address, "Role target");
        const { clientConfig } = operationalConfig("admin", opts, command);
        const client = new BcForgeTokenClient(clientConfig);
        const flags = await Promise.all(
          roles.map(async (role) => [
            roleFields[role],
            await hasRole(client, role, target),
          ]),
        );
        writeJson({ address: target, ...Object.fromEntries(flags) });
      }),
  );

  return root;
}
