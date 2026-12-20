// SPDX-License-Identifier: MIT
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { createGunzip } from "node:zlib";

export type DatabaseType = "postgres" | "sqlite";

export interface BackupMetadata {
  version: 1;
  database: DatabaseType;
  filename: string;
  createdAt: string;
  compression: "gzip";
  checksumAlgorithm: "sha256";
  checksum: string;
  sizeBytes: number;
}

export function waitForCommand(child: ReturnType<typeof spawn>): Promise<void> {
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${child.spawnfile} failed (${signal ?? `exit ${code}`})`));
      }
    });
  });
}

export function runCommand(command: string, args: string[], env = process.env) {
  return waitForCommand(spawn(command, args, { stdio: "inherit", env }));
}

export async function verifySqlite(path: string) {
  const { stdout } = await promisify(execFile)("sqlite3", [
    "-batch", "-bail", "-readonly", "-noheader", path, "PRAGMA quick_check(1)",
  ]);
  if (stdout.trim() !== "ok") throw new Error("SQLite snapshot did not pass quick_check");
}

export function postgresConnection(url: string) {
  let connection: URL;
  try {
    connection = new URL(url);
  } catch {
    throw new Error("Expected a PostgreSQL connection URL");
  }
  if (!["postgres:", "postgresql:"].includes(connection.protocol) || connection.pathname.length <= 1) {
    throw new Error("Expected a PostgreSQL connection URL with a database name");
  }
  if (connection.searchParams.has("sslpassword")) {
    throw new Error("Supply TLS private-key credentials outside the connection URL");
  }
  const env = { ...process.env };
  const password = connection.searchParams.get("password") ?? connection.password;
  if (password) {
    try {
      env.PGPASSWORD = connection.searchParams.has("password") ? password : decodeURIComponent(password);
    } catch {
      throw new Error("Invalid encoding in PostgreSQL URL password");
    }
  }
  connection.password = "";
  connection.searchParams.delete("password");
  for (const option of ["schema", "connection_limit", "pool_timeout", "pgbouncer"]) {
    connection.searchParams.delete(option);
  }
  return { env, database: connection.href };
}

export async function inspectArchive(path: string, destination?: Writable) {
  const hash = createHash("sha256");
  let sizeBytes = 0;
  const digest = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      hash.update(chunk);
      sizeBytes += chunk.length;
      callback(null, chunk);
    },
  });
  await pipeline(
    createReadStream(path),
    digest,
    createGunzip(),
    destination ?? new Writable({ write: (_chunk, _encoding, callback) => callback() }),
  );
  return { checksum: hash.digest("hex"), sizeBytes };
}
