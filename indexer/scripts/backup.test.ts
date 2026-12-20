// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createBackup } from "./backup";
import { restoreBackup } from "./restore";

test("restore rejects a mismatched archive before opening a database", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "indexer-backup-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const archive = join(directory, "backup.gz");
  const valid = gzipSync("initial snapshot");
  const changed = gzipSync("modified snapshot");
  await writeFile(archive, changed);
  await writeFile(`${archive}.metadata.json`, JSON.stringify({
    version: 1, database: "sqlite", filename: "backup.gz", createdAt: new Date().toISOString(),
    compression: "gzip", checksumAlgorithm: "sha256", sizeBytes: valid.length,
    checksum: createHash("sha256").update(valid).digest("hex"),
  }));
  const target = join(directory, "restored.sqlite");
  await assert.rejects(restoreBackup(archive, { database: "sqlite", path: target }), /checksum or size/);
  await assert.rejects(readFile(target), { code: "ENOENT" });
});

test("SQLite backup and restore round-trips data and refuses overwrites", async (t) => {
  const version = spawnSync("sqlite3", ["--version"]);
  if ((version.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
    t.skip("sqlite3 is not installed");
    return;
  }
  assert.ifError(version.error);
  assert.equal(version.status, 0);

  const directory = await mkdtemp(join(tmpdir(), "indexer-backup-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, "source.sqlite");
  const output = join(directory, "restored.sqlite");
  const oldPath = process.env.SQLITE_PATH;
  process.env.SQLITE_PATH = source;
  t.after(() => {
    if (oldPath === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = oldPath;
  });
  execFileSync("sqlite3", [source, "CREATE TABLE events (ledger INTEGER); INSERT INTO events VALUES (123);"]);
  const backup = { database: "sqlite", outputDirectory: directory, filename: "backup.gz" } as const;
  const result = await createBackup(backup);
  const archive = join(directory, backup.filename);
  const contents = await readFile(archive);
  assert.equal(result.checksum, createHash("sha256").update(contents).digest("hex"));
  assert.equal(result.sizeBytes, contents.length);
  const destination = { database: "sqlite", path: output } as const;
  await restoreBackup(archive, destination);
  assert.equal(execFileSync("sqlite3", [output, "SELECT ledger FROM events"], { encoding: "utf8" }).trim(), "123");
  await assert.rejects(createBackup(backup), { code: "EEXIST" });
  await assert.rejects(restoreBackup(archive, destination), { code: "EEXIST" });
  assert.deepEqual(await readFile(archive), contents);
});
