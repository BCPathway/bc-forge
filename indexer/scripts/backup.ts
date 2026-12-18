#!/usr/bin/env node
// SPDX-License-Identifier: MIT

/**
 * Database backup utility for the BC Forge indexer.
 *
 * Supported databases:
 * - PostgreSQL: pg_dump -> gzip
 * - SQLite: sqlite3 .backup -> gzip
 *
 * Outputs:
 * - Compressed database backup (.gz)
 * - Metadata manifest (.metadata.json)
 *
 * Environment:
 * - DATABASE_URL: PostgreSQL connection string
 * - DATABASE_TYPE: "postgres" | "sqlite"
 * - SQLITE_PATH: SQLite database file path
 *
 * Usage:
 *   tsx scripts/backup.ts
 *   tsx scripts/backup.ts --output ./backups
 *   tsx scripts/backup.ts --database postgres --output ./backups
 *   tsx scripts/backup.ts --database sqlite --filename my-backup.gz
 */

import { createReadStream, createWriteStream } from "node:fs";
import {
  link,
  mkdir,
  mkdtemp,
  rm,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { createGzip } from "node:zlib";
import { pipeline } from "node:stream/promises";
import {
  inspectArchive, postgresConnection, runCommand, verifySqlite, waitForCommand,
  type BackupMetadata, type DatabaseType,
} from "./backup-format";

/* -------------------------------------------------------------------------- */
/* Types                                                                      */
/* -------------------------------------------------------------------------- */

interface BackupOptions {
  database: DatabaseType;
  outputDirectory: string;
  filename?: string;
}

interface CliOptions {
  output?: string;
  database?: DatabaseType;
  filename?: string;
  help: boolean;
}

/* -------------------------------------------------------------------------- */
/* Constants                                                                   */
/* -------------------------------------------------------------------------- */

const DEFAULT_OUTPUT_DIRECTORY = "./backups";

const SQLITE_PATH_ENV = "SQLITE_PATH";
const DATABASE_URL_ENV = "DATABASE_URL";
const DATABASE_TYPE_ENV = "DATABASE_TYPE";

const EXIT_FAILURE = 1;

/* -------------------------------------------------------------------------- */
/* CLI                                                                        */
/* -------------------------------------------------------------------------- */

function printUsage(): void {
  console.log(`
Indexer Database Backup

Usage:
  tsx scripts/backup.ts [options]

Options:
  --output <directory>    Backup output directory (default: ${DEFAULT_OUTPUT_DIRECTORY})
  --database <type>       Database type: postgres | sqlite
  --filename <name>       Custom backup filename
  --help                 Display this help message

Environment:
  DATABASE_TYPE          postgres | sqlite
  DATABASE_URL          PostgreSQL connection string
  SQLITE_PATH           SQLite database file path

Examples:
  tsx scripts/backup.ts
  tsx scripts/backup.ts --output ./backups
  tsx scripts/backup.ts --database sqlite --output ./backups
  tsx scripts/backup.ts --filename indexer-backup.gz
`);
}

function parseArgs(args: string[]): CliOptions {
  const options: CliOptions = {
    help: false,
  };

  for (let i = 0; i < args.length; i += 1) {
    const argument = args[i];

    switch (argument) {
      case "--help":
      case "-h":
        options.help = true;
        break;

      case "--output":
        options.output = args[++i];
        if (!options.output) {
          throw new Error("--output requires a directory path");
        }
        break;

      case "--database":
        options.database = parseDatabaseType(args[++i]);
        break;

      case "--filename":
        options.filename = args[++i];
        if (!options.filename) {
          throw new Error("--filename requires a filename");
        }
        break;

      default:
        throw new Error(`Unknown argument: ${argument}`);
    }
  }

  return options;
}

/* -------------------------------------------------------------------------- */
/* Database configuration                                                     */
/* -------------------------------------------------------------------------- */

function parseDatabaseType(value: string | undefined): DatabaseType {
  if (value === "postgres" || value === "sqlite") {
    return value;
  }

  throw new Error(
    `Invalid database type "${value}". Expected "postgres" or "sqlite".`,
  );
}

function resolveDatabaseType(explicitType?: DatabaseType): DatabaseType {
  if (explicitType) {
    return explicitType;
  }

  const environmentType = process.env[DATABASE_TYPE_ENV];

  if (environmentType) {
    return parseDatabaseType(environmentType);
  }

  // Infer from available configuration when DATABASE_TYPE is not set.
  if (process.env[DATABASE_URL_ENV]) {
    return "postgres";
  }

  if (process.env[SQLITE_PATH_ENV]) {
    return "sqlite";
  }

  throw new Error(
    `Database type not configured. Set ${DATABASE_TYPE_ENV}, ${DATABASE_URL_ENV}, or ${SQLITE_PATH_ENV}.`,
  );
}

/* -------------------------------------------------------------------------- */
/* Utility functions                                                          */
/* -------------------------------------------------------------------------- */

function timestampForFilename(date = new Date()): string {
  return date.toISOString().replace(/[:.]/g, "-");
}

function createDefaultFilename(database: DatabaseType): string {
  return `indexer-${database}-backup-${timestampForFilename()}.gz`;
}

function validateFilename(filename: string): void {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*\.gz$/.test(filename)) {
    throw new Error("Use a .gz backup filename containing only letters, digits, dots, underscores or dashes");
  }
}

/* -------------------------------------------------------------------------- */
/* PostgreSQL backup                                                          */
/* -------------------------------------------------------------------------- */

async function createPostgresDump(outputPath: string): Promise<void> {
  const databaseUrl = process.env[DATABASE_URL_ENV];

  if (!databaseUrl) {
    throw new Error(`${DATABASE_URL_ENV} is required for PostgreSQL backups.`);
  }

  const { database, env } = postgresConnection(databaseUrl);
  const child = spawn("pg_dump", ["--no-owner", "--no-privileges", "--format=plain", "--no-password", "--dbname", database], {
    stdio: ["ignore", "pipe", "inherit"],
    env,
  });
  const completion = waitForCommand(child);
  const compression = pipeline(child.stdout, createGzip({ level: 9 }), createWriteStream(outputPath, { flags: "wx", mode: 0o600 }));
  try {
    await Promise.all([compression, completion]);
  } catch (error) {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await Promise.allSettled([compression, completion]);
    throw error;
  }
}

/* -------------------------------------------------------------------------- */
/* SQLite backup                                                             */
/* -------------------------------------------------------------------------- */

async function createSqliteDump(outputPath: string, snapshotPath: string): Promise<void> {
  const sqlitePath = process.env[SQLITE_PATH_ENV];

  if (!sqlitePath) {
    throw new Error(`${SQLITE_PATH_ENV} is required for SQLite backups.`);
  }

  await runCommand("sqlite3", [
    "-batch", "-bail", "-readonly", resolve(sqlitePath),
    `VACUUM INTO '${snapshotPath.replaceAll("'", "''")}'`,
  ]);
  await verifySqlite(snapshotPath);
  await pipeline(
    createReadStream(snapshotPath),
    createGzip({ level: 9 }),
    createWriteStream(outputPath, { flags: "wx", mode: 0o600 }),
  );
}

/* -------------------------------------------------------------------------- */
/* Main backup operation                                                      */
/* -------------------------------------------------------------------------- */

export async function createBackup(
  options: BackupOptions,
): Promise<BackupMetadata> {
  const database = options.database;
  const outputDirectory = resolve(options.outputDirectory);
  const filename = options.filename ?? createDefaultFilename(database);

  validateFilename(filename);

  await mkdir(outputDirectory, { recursive: true });

  const backupPath = join(outputDirectory, filename);
  const temporaryDirectory = await mkdtemp(join(outputDirectory, ".indexer-backup-"));
  const archive = join(temporaryDirectory, "backup.gz");
  const snapshot = join(temporaryDirectory, "backup.sqlite");
  const manifest = join(temporaryDirectory, "manifest.json");

  console.log(`Starting ${database} backup...`);

  try {
    if (database === "postgres") {
      await createPostgresDump(archive);
    } else {
      await createSqliteDump(archive, snapshot);
    }

    const metadata: BackupMetadata = {
      version: 1,
      database,
      filename,
      createdAt: new Date().toISOString(),
      compression: "gzip",
      checksumAlgorithm: "sha256",
      ...(await inspectArchive(archive)),
    };
    await writeFile(manifest, JSON.stringify(metadata, null, 2), { flag: "wx", mode: 0o600 });
    await link(archive, backupPath);
    try {
      await link(manifest, `${backupPath}.metadata.json`);
    } catch (error) {
      await rm(backupPath);
      throw error;
    }

    console.log("Backup completed successfully.");
    console.log(`Backup file: ${backupPath}`);
    console.log(`Size: ${metadata.sizeBytes} bytes`);
    console.log(`SHA-256: ${metadata.checksum}`);

    return metadata;
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

/* -------------------------------------------------------------------------- */
/* CLI entrypoint                                                            */
/* -------------------------------------------------------------------------- */

async function main(): Promise<void> {
  const cliOptions = parseArgs(process.argv.slice(2));

  if (cliOptions.help) {
    printUsage();
    return;
  }

  const database = resolveDatabaseType(cliOptions.database);

  const options: BackupOptions = {
    database,
    outputDirectory: cliOptions.output ?? DEFAULT_OUTPUT_DIRECTORY,
    filename: cliOptions.filename,
  };

  await createBackup(options);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    const message =
      error instanceof Error ? error.message : String(error);

    console.error(`Backup failed: ${message}`);
    process.exitCode = EXIT_FAILURE;
  });
}