// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import chalk from "chalk";
import { Command } from "commander";
import logger from "../utils/logger.js";
import { writeJson } from "../utils/output.js";

export interface StateChange {
  path: string;
  kind: "added" | "removed" | "changed";
  before?: unknown;
  after?: unknown;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Compare two parsed JSON documents. Objects are compared key by key and
 * arrays element by element, so each change points at the deepest difference.
 */
export function diffState(
  before: unknown,
  after: unknown,
  path = "",
): StateChange[] {
  if (isDeepStrictEqual(before, after)) return [];

  const bothArrays = Array.isArray(before) && Array.isArray(after);
  if (!bothArrays && !(isPlainObject(before) && isPlainObject(after))) {
    return [{ path: path || "(root)", kind: "changed", before, after }];
  }

  const left = before as Record<string, unknown>;
  const right = after as Record<string, unknown>;
  const keys = [...new Set([...Object.keys(left), ...Object.keys(right)])];
  if (!bothArrays) keys.sort();

  return keys.flatMap((key): StateChange[] => {
    const child = bothArrays ? `${path}[${key}]` : path ? `${path}.${key}` : key;
    if (!Object.hasOwn(left, key)) {
      return [{ path: child, kind: "added", after: right[key] }];
    }
    if (!Object.hasOwn(right, key)) {
      return [{ path: child, kind: "removed", before: left[key] }];
    }
    return diffState(left[key], right[key], child);
  });
}

export function formatChange(change: StateChange): string {
  const show = (value: unknown) => JSON.stringify(value);
  switch (change.kind) {
    case "added":
      return chalk.green(`+ ${change.path}: ${show(change.after)}`);
    case "removed":
      return chalk.red(`- ${change.path}: ${show(change.before)}`);
    case "changed":
      return chalk.yellow(
        `~ ${change.path}: ${show(change.before)} -> ${show(change.after)}`,
      );
  }
}

function readSnapshot(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf-8"));
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Cannot read snapshot ${file}: ${reason}`);
  }
}

export function createDiffCommand(): Command {
  return new Command("diff")
    .description("Show the storage changes between two JSON state snapshots")
    .argument("<before>", "Earlier snapshot file")
    .argument("<after>", "Later snapshot file")
    .option("--json", "Print the changes as JSON")
    .option("--exit-code", "Exit with status 1 when the snapshots differ")
    .action((before: string, after: string, options) => {
      try {
        const changes = diffState(readSnapshot(before), readSnapshot(after));
        if (options.json) {
          writeJson({ changes });
        } else if (changes.length === 0) {
          logger.info("No differences.");
        } else {
          for (const change of changes) {
            process.stdout.write(`${formatChange(change)}\n`);
          }
        }
        if (options.exitCode && changes.length > 0) process.exitCode = 1;
      } catch (err) {
        logger.error(err instanceof Error ? err.message : String(err));
        process.exitCode = 2;
      }
    });
}
