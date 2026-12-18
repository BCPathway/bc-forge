// SPDX-License-Identifier: MIT
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { StrKey } from "@stellar/stellar-sdk";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
let schemaPath = path.resolve(__dirname, "../schema/bc-forge.schema.json");
if (!fs.existsSync(schemaPath)) {
  const srcSchemaPath = path.resolve(
    __dirname,
    "../../src/schema/bc-forge.schema.json",
  );
  if (fs.existsSync(srcSchemaPath)) {
    schemaPath = srcSchemaPath;
  }
}
const bcForgeSchema = fs.existsSync(schemaPath)
  ? JSON.parse(fs.readFileSync(schemaPath, "utf-8"))
  : {};

export interface ContractDeploymentConfig {
  contractId?: string;
  wasmHash?: string;
  deployer?: string;
  adminContractId?: string;
  tokenContractId?: string;
  linkedContracts?: Record<string, string>;
  [key: string]: unknown;
}

export interface BcForgeConfig {
  version?: string;
  name: string;
  symbol: string;
  decimals?: number;
  admin?: string;
  superAdmin?: string;
  network?:
    | "mainnet"
    | "testnet"
    | "futurenet"
    | "standalone"
    | "local"
    | "custom"
    | string;
  rpcUrl?: string;
  networkPassphrase?: string;
  secretKey?: string;
  contracts?: Record<string, ContractDeploymentConfig>;
  /** Named address book: account name to Ed25519 public key (G...). */
  accounts?: Record<string, string>;
  [key: string]: unknown;
}

export interface ConfigValidationResult {
  valid: boolean;
  errors: string[];
  config?: BcForgeConfig;
}

export interface ConfigParseResult {
  success: boolean;
  config?: BcForgeConfig;
  errors?: string[];
  filePath?: string;
}

export const DEFAULT_CONFIG_FILENAME = ".bc-forge.json";

/**
 * Absolute path of the default `.bc-forge.json` in the current working directory.
 *
 * CLI commands pass this explicitly so a missing config is created on first
 * use. Library callers that omit `configPath` only update a config that
 * already exists; see `initializeSuperAdmin` and `connectContractIds`.
 */
export function defaultConfigPath(cwd: string = process.cwd()): string {
  return path.resolve(cwd, DEFAULT_CONFIG_FILENAME);
}
const ACCOUNT_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

/**
 * Reject address-book entries whose StrKey checksum does not match.
 * Shape-only checks (56-character G...) still let a typo through.
 */
function validateAccountBook(accounts: unknown): string[] {
  if (accounts === undefined) return [];
  if (
    accounts === null ||
    typeof accounts !== "object" ||
    Array.isArray(accounts)
  ) {
    return ["accounts: must be an object mapping names to public keys"];
  }

  const errors: string[] = [];
  for (const [name, key] of Object.entries(
    accounts as Record<string, unknown>,
  )) {
    if (!ACCOUNT_NAME_PATTERN.test(name)) {
      errors.push(
        `accounts/${name}: invalid account name. Use a letter followed by letters, digits, "_" or "-".`,
      );
    }
    if (typeof key !== "string" || !StrKey.isValidEd25519PublicKey(key)) {
      errors.push(
        `accounts/${name}: invalid public key "${String(key)}". Stellar StrKey checksum check failed.`,
      );
    }
  }
  return errors;
}

import { Ajv } from "ajv";

const ajv = new Ajv({ allErrors: true, useDefaults: true });
const validate = ajv.compile(bcForgeSchema);

/**
 * Formats detailed error messages from AJV validation errors.
 */
function formatValidationErrors(errors: any[] | null | undefined): string[] {
  if (!errors || errors.length === 0) {
    return ["Configuration validation failed."];
  }

  return errors.map((error) => {
    const path = error.instancePath || "/";
    const keyword = error.keyword;
    const params = error.params;

    switch (keyword) {
      case "type":
        return `${path || "root"}: expected ${params.type}, got ${typeof error.data}`;
      case "required":
        return `Missing required field: "${params.missingProperty}"`;
      case "enum":
        return `${path}: must be one of [${params.allowedValues.join(", ")}], got "${error.data}"`;
      case "pattern":
        return `${path}: invalid format. Expected pattern: ${params.pattern}`;
      case "minimum":
        return `${path}: must be >= ${params.limit}, got ${error.data}`;
      case "maximum":
        return `${path}: must be <= ${params.limit}, got ${error.data}`;
      case "additionalProperties":
        return `${path}: unexpected additional property "${params.additionalProperty}"`;
      default:
        return `${path || "root"}: ${error.message}`;
    }
  });
}

/**
 * Validates a configuration object against the .bc-forge.json schema.
 */
export function validateConfig(data: unknown): ConfigValidationResult {
  if (data === null || typeof data !== "object") {
    return {
      valid: false,
      errors: ["Configuration must be a valid JSON object, got " + typeof data],
    };
  }

  if (Array.isArray(data)) {
    return {
      valid: false,
      errors: ["Configuration must be a JSON object, not an array"],
    };
  }

  const valid = validate(data);
  if (!valid) {
    return {
      valid: false,
      errors: formatValidationErrors(validate.errors),
    };
  }

  const config = data as BcForgeConfig;
  const accountErrors = validateAccountBook(config.accounts);
  if (accountErrors.length > 0) {
    return {
      valid: false,
      errors: accountErrors,
    };
  }

  return {
    valid: true,
    errors: [],
    config: {
      version: "1.0.0",
      decimals: 7,
      network: "testnet",
      ...config,
    },
  };
}

let selectedProfile: string | undefined;

/** Select the `profiles.<name>` block to apply; `undefined` clears it. */
export function setActiveProfile(name: string | undefined): void {
  selectedProfile = name?.trim() || undefined;
}

/** The `--profile` value, falling back to `BC_FORGE_PROFILE`. */
export function getActiveProfile(): string | undefined {
  return selectedProfile ?? (process.env.BC_FORGE_PROFILE?.trim() || undefined);
}

/**
 * Overlay the profile's keys on the base configuration. Each key a profile
 * sets replaces the base value as a whole.
 */
function applyProfile(data: any, name: string): Record<string, unknown> {
  const profiles = data?.profiles;
  if (!profiles || !Object.hasOwn(profiles, name)) {
    const known = Object.keys(profiles ?? {}).join(", ") || "none";
    throw new Error(`Unknown profile "${name}". Defined profiles: ${known}.`);
  }
  return { ...data, ...profiles[name] };
}

/**
 * With a profile active, write changed keys into that profile so that profile
 * values never leak into the base configuration.
 */
function foldIntoProfile(
  config: BcForgeConfig,
  targetPath: string,
  name: string,
): BcForgeConfig {
  const raw = JSON.parse(fs.readFileSync(targetPath, "utf-8"));
  const merged = validateConfig(applyProfile(raw, name)).config ?? raw;
  for (const [key, value] of Object.entries(config)) {
    if (key !== "profiles" && !isDeepStrictEqual(value, merged[key])) {
      raw.profiles[name][key] = value;
    }
  }
  return raw;
}

/**
 * Loads and validates .bc-forge.json deployment configuration.
 * @param customPath Optional custom file path. Defaults to `.bc-forge.json` in the current working directory.
 */
export function loadConfigFile(customPath?: string): ConfigParseResult {
  const targetPath = customPath
    ? path.resolve(customPath)
    : path.resolve(process.cwd(), DEFAULT_CONFIG_FILENAME);

  if (!fs.existsSync(targetPath)) {
    if (customPath) {
      return {
        success: false,
        errors: [`Configuration file not found at path: ${targetPath}`],
        filePath: targetPath,
      };
    }
    return {
      success: false,
      errors: [`Configuration file ${DEFAULT_CONFIG_FILENAME} not found.`],
      filePath: targetPath,
    };
  }

  let rawContent: string;
  try {
    rawContent = fs.readFileSync(targetPath, "utf-8");
  } catch (err: any) {
    return {
      success: false,
      errors: [`Failed to read configuration file: ${err.message}`],
      filePath: targetPath,
    };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawContent);
  } catch (err: any) {
    return {
      success: false,
      errors: [
        `Invalid JSON syntax in ${path.basename(targetPath)}: ${err.message}`,
      ],
      filePath: targetPath,
    };
  }

  const profile = getActiveProfile();
  if (profile) {
    try {
      parsedJson = applyProfile(parsedJson, profile);
    } catch (err: any) {
      return { success: false, errors: [err.message], filePath: targetPath };
    }
  }

  const validation = validateConfig(parsedJson);
  if (!validation.valid) {
    return {
      success: false,
      errors: validation.errors,
      filePath: targetPath,
    };
  }

  return {
    success: true,
    config: validation.config,
    filePath: targetPath,
  };
}

/**
 * Saves configuration object to .bc-forge.json file after validation.
 */
export function saveConfigFile(
  config: BcForgeConfig,
  customPath?: string,
): { success: boolean; filePath: string; errors?: string[] } {
  const targetPath = customPath
    ? path.resolve(customPath)
    : path.resolve(process.cwd(), DEFAULT_CONFIG_FILENAME);

  const validation = validateConfig(config);
  if (!validation.valid) {
    return {
      success: false,
      filePath: targetPath,
      errors: validation.errors,
    };
  }

  try {
    const profile = getActiveProfile();
    const output =
      profile && fs.existsSync(targetPath)
        ? foldIntoProfile(validation.config!, targetPath, profile)
        : validation.config;
    const jsonString = JSON.stringify(output, null, 2);
    fs.writeFileSync(targetPath, jsonString, "utf-8");
    return {
      success: true,
      filePath: targetPath,
    };
  } catch (err: any) {
    return {
      success: false,
      filePath: targetPath,
      errors: [`Failed to write configuration file: ${err.message}`],
    };
  }
}
