import { EventEmitter } from "node:events";
import { getPrismaClient } from "./lib/prisma";
import { logger } from "./lib/logger";
import { validateWebhookUrl } from "./lib/urlSafety";
import { enqueueFailedDelivery, WebhookHttpError } from "./webhooks/retryQueue";
import { eventsProcessed } from "./metrics";

export type IndexerEventType =
  | "mint"
  | "transfer"
  | "burn"
  | "vaultDeposit"
  | "vaultWithdraw"
  | "vaultClaim"
  | "wrapperUpdate"
  | "vestingClaim"
  | "splitDistribution"
  | "splitFailure"
  | "frozenAccount";

export type IndexerEvent = {
  type: IndexerEventType;
  data: Record<string, unknown>;
};

type IndexerEventListener = (event: IndexerEvent) => void;

type WebhookTarget = {
  id: string;
  url: string;
};

type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

const MAX_WEBHOOK_ATTEMPTS = 2;
const WEBHOOK_TIMEOUT_MS = 10_000;
const DEFAULT_RETRY_DELAY_MS = 100;

const eventBus = new EventEmitter();
eventBus.setMaxListeners(0);

let webhookFetch: FetchLike = globalThis.fetch.bind(globalThis);
const pendingDeliveries = new Set<Promise<void>>();

function formatError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function getRetryDelayMs(): number {
  const raw = process.env.WEBHOOK_RETRY_DELAY_MS;
  if (!raw) return DEFAULT_RETRY_DELAY_MS;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_RETRY_DELAY_MS;
}

function delay(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  // Keep this timer referenced: an awaited delivery must reach its retry.
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isValidWebhookUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

/**
 * Subscribe to newly persisted indexer events.
 *
 * Returns an unsubscribe callback so long-lived SSE clients can detach when
 * their connection closes.
 */
export function subscribeIndexerEvents(
  listener: IndexerEventListener,
): () => void {
  eventBus.on("event", listener);
  return () => {
    eventBus.off("event", listener);
  };
}

/** POST one serialized event to a webhook URL. */
export function postWebhook(
  url: string,
  body: string,
  eventType: string,
): Promise<Response> {
  return webhookFetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-indexer-event": eventType,
    },
    body,
    signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
  });
}

/**
 * Deliver one event to one webhook, retrying once immediately. A delivery that
 * still fails goes to the persistent retry queue.
 */
async function deliverWebhook(
  target: WebhookTarget,
  event: IndexerEvent,
): Promise<void> {
  if (!isValidWebhookUrl(target.url)) {
    logger.error("skipping webhook delivery for invalid URL", {
      webhookId: target.id,
      eventType: event.type,
    });
    return;
  }

  let lastError: unknown;
  const payload = JSON.stringify(event);

  for (let attempt = 1; attempt <= MAX_WEBHOOK_ATTEMPTS; attempt += 1) {
    try {
      const safety = await validateWebhookUrl(target.url);
      if (!safety.ok) {
        logger.warn("webhook delivery blocked by URL safety check", {
          webhookId: target.id,
          eventType: event.type,
          reason: safety.reason,
        });
        return;
      }

      const response = await postWebhook(target.url, payload, event.type);

      if (!response.ok) {
        void response.body?.cancel().catch(() => undefined);
        throw new WebhookHttpError(response.status);
      }

      void response.body?.cancel().catch(() => undefined);

      if (attempt > 1) {
        logger.info("webhook delivery recovered after retry", {
          webhookId: target.id,
          eventType: event.type,
        });
      }
      return;
    } catch (error: unknown) {
      lastError = error;
      logger.warn("webhook delivery attempt failed", {
        webhookId: target.id,
        eventType: event.type,
        attempt,
        error: formatError(error),
      });

      if (attempt < MAX_WEBHOOK_ATTEMPTS) {
        await delay(getRetryDelayMs());
      }
    }
  }

  logger.error("webhook delivery failed after retry", {
    webhookId: target.id,
    eventType: event.type,
    error: formatError(lastError),
  });

  try {
    await enqueueFailedDelivery(
      target.id,
      event.type,
      payload,
      MAX_WEBHOOK_ATTEMPTS,
      lastError,
    );
  } catch (error: unknown) {
    logger.error("failed to queue webhook delivery", {
      webhookId: target.id,
      eventType: event.type,
      error,
    });
  }
}

/**
 * POST an indexer event to every registered webhook.
 *
 * Targets are delivered concurrently. One broken hook never prevents another
 * hook from receiving the event.
 */
export async function deliverIndexerEventToWebhooks(
  event: IndexerEvent,
): Promise<void> {
  const targets = (await getPrismaClient().webhook.findMany({
    select: { id: true, url: true },
  })) as WebhookTarget[];

  if (targets.length === 0) return;

  await Promise.allSettled(
    targets.map((target) => deliverWebhook(target, event)),
  );
}

/**
 * Publish an event after its database row has been committed.
 *
 * SSE subscribers are notified synchronously, while webhook I/O is deliberately
 * detached from the indexer loop so a slow or unavailable endpoint cannot block
 * ledger ingestion.
 */
export function publishIndexerEvent(event: IndexerEvent): void {
  eventsProcessed.inc({ type: event.type });
  eventBus.emit("event", event);

  const delivery = deliverIndexerEventToWebhooks(event)
    .catch((error: unknown) => {
      logger.error("failed to load or deliver registered webhooks", {
        eventType: event.type,
        error: formatError(error),
      });
    })
    .finally(() => {
      pendingDeliveries.delete(delivery);
    });

  pendingDeliveries.add(delivery);
}

/** Test-only hook for deterministic webhook delivery tests. */
export function setWebhookFetchForTests(fetchImpl?: FetchLike): void {
  webhookFetch = fetchImpl ?? globalThis.fetch.bind(globalThis);
}

/** Test-only helper to await any detached webhook deliveries started by publishIndexerEvent. */
export async function flushWebhookDeliveriesForTests(): Promise<void> {
  await Promise.allSettled([...pendingDeliveries]);
}