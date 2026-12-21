import express from "express";
import { runIndexer } from "./indexer";
import { postWebhook } from "./events";
import { startWebhookRetryWorker } from "./webhooks/retryQueue";
import { startDailyRollupJob } from "./dailyRollups";
import apiRouter, { jsonErrorHandler } from "./api";
import { healthHandler } from "./health";
import { healthzHandler } from "./healthz";
import { versionHandler } from "./version";
import { disconnectPrismaClient } from "./lib/prisma";
import { logFatalIndexerError, logShutdown, logStartup } from "./lib/lifecycle";
import dotenv from "dotenv";
import { metricsHandler } from "./metrics";

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());

// API Layer
app.use("/api/v1", apiRouter);

// Health/readiness probe — outside the /api/v1 router and unauthenticated
// so hosting probes never need the API token.
app.get("/health", (req, res) => {
  void healthHandler(req, res);
});

app.get("/healthz", (req, res) => {
  void healthzHandler(req, res);
});

// Build metadata (version + git revision) — also unauthenticated and outside
// the /api/v1 router. Reports only the BUILD_* allowlist, never other env vars.
app.get("/version", (req, res) => {
  versionHandler(req, res);
});

// Prometheus scrape target, unauthenticated like /health. Keep it off the
// public internet.
app.get('/metrics', (req, res) => {
  void metricsHandler(req, res);
});

// JSON error handler (registered after all routes).
app.use(jsonErrorHandler);

app.listen(PORT, () => {
  logStartup(PORT);

  startWebhookRetryWorker(postWebhook);
  startDailyRollupJob();

  // Start the indexer background process
  runIndexer().catch((err) => {
    logFatalIndexerError(err);
    process.exit(1);
  });
});

async function shutdown(signal: string): Promise<void> {
  logShutdown(signal);
  await disconnectPrismaClient();
  process.exit(0);
}

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});

process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});
