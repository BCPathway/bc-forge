import { EventEmitter } from "node:events";
import { getPrismaClient } from "./lib/prisma";
import { logger } from "./lib/logger";
import { enqueueFailedDelivery, WebhookHttpError } from "./webhooks/retryQueue";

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
  | "splitFailure";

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

const eventBus = new EventEmitter();
eventBus.setMaxListeners(0);

let webhookFetch: FetchLike = globalThis.fetch.bind(globalThis);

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
export function postWebhook(url: string, body: string): Promise<Response> {
  return webhookFetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
    signal: AbortSignal.timeout(10_000),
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
  let lastError: unknown;

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const response = await postWebhook(target.url, JSON.stringify(event));

      if (!response.ok) {
        throw new WebhookHttpError(response.status);
      }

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
        error,
      });
    }
  }

  logger.error("webhook delivery failed after retry", {
    webhookId: target.id,
    eventType: event.type,
    error: lastError,
  });

  try {
    await enqueueFailedDelivery(
      target.id,
      event.type,
      JSON.stringify(event),
      2,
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
  eventBus.emit("event", event);

  void deliverIndexerEventToWebhooks(event).catch((error: unknown) => {
    logger.error("failed to load or deliver registered webhooks", {
      eventType: event.type,
      error,
    });
  });
}

/** Test-only hook for deterministic webhook delivery tests. */
export function setWebhookFetchForTests(fetchImpl?: FetchLike): void {
  webhookFetch = fetchImpl ?? globalThis.fetch.bind(globalThis);
}
