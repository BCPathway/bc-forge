#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import { createWriteStream } from "node:fs";
import { link, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { inspectArchive, postgresConnection, runCommand, verifySqlite, type BackupMetadata } from "./backup-format";

type Destination = { database: "sqlite"; path: string } | { database: "postgres"; url: string };

function isBackupMetadata(value: unknown): value is BackupMetadata {
  if (!value || typeof value !== "object") return false;
  const fields: Record<string, unknown> = Object.fromEntries(Object.entries(value));
  return fields.version === 1 &&
    (fields.database === "sqlite" || fields.database === "postgres") &&
    typeof fields.filename === "string" &&
    typeof fields.createdAt === "string" &&
    fields.compression === "gzip" &&
    fields.checksumAlgorithm === "sha256" &&
    typeof fields.checksum === "string" && /^[a-f0-9]{64}$/.test(fields.checksum) &&
    typeof fields.sizeBytes === "number" && Number.isSafeInteger(fields.sizeBytes) && fields.sizeBytes > 0;
}

export async function restoreBackup(archivePath: string, destination: Destination): Promise<void> {
  const archive = resolve(archivePath);
  const manifest: unknown = JSON.parse(await readFile(`${archive}.metadata.json`, "utf8"));
  if (!isBackupMetadata(manifest) || manifest.filename !== basename(archive)) {
    throw new Error("Invalid backup manifest or archive filename");
  }
  if (manifest.database !== destination.database) {
    throw new Error(`Backup requires a ${manifest.database} restore target`);
  }

  const output = destination.database === "sqlite" ? resolve(destination.path) : undefined;
  const directory = await mkdtemp(join(output ? dirname(output) : tmpdir(), ".indexer-restore-"));
  const snapshot = join(directory, "snapshot");
  try {
    const restored = await inspectArchive(archive, createWriteStream(snapshot, { flags: "wx", mode: 0o600 }));
    if (restored.checksum !== manifest.checksum || restored.sizeBytes !== manifest.sizeBytes) {
      throw new Error("Backup checksum or size does not match the manifest");
    }

    if (destination.database === "postgres") {
      const { database, env } = postgresConnection(destination.url);
      await runCommand("psql", [
        "--no-psqlrc", "--no-password", "--single-transaction", "--set=ON_ERROR_STOP=1",
        "--dbname", database, "--file", snapshot,
      ], env);
    } else {
      await verifySqlite(snapshot);
      await link(snapshot, resolve(destination.path));
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function main(args: string[]): Promise<void> {
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    console.log("Usage: restore.ts <backup.gz> [--sqlite-output <new-file>]");
    console.log("For PostgreSQL, set RESTORE_DATABASE_URL to an empty target database.");
    return;
  }
  if (args.length === 3 && args[1] === "--sqlite-output") {
    await restoreBackup(args[0], { database: "sqlite", path: args[2] });
  } else if (args.length === 1 && !args[0].startsWith("-")) {
    const url = process.env.RESTORE_DATABASE_URL;
    if (!url) throw new Error("RESTORE_DATABASE_URL is required for PostgreSQL restore");
    await restoreBackup(args[0], { database: "postgres", url });
  } else {
    throw new Error("Expected a backup path, optionally followed by --sqlite-output <new-file>");
  }
  console.log("Restore completed successfully.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error("Restore failed:", error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
