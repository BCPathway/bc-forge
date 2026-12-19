import { getPrismaClient } from "../lib/prisma";
import { logger } from "../lib/logger";

/** Total delivery attempts, counting the two made when the event is published. */
export const MAX_WEBHOOK_ATTEMPTS = 5;
export const WEBHOOK_BACKOFF_BASE_MS = 30_000;
const BATCH_SIZE = 50;

export type WebhookSender = (
  url: string,
  body: string,
  eventType: string,
) => Promise<Response>;

export class WebhookHttpError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
  }
}

/** Network errors, timeouts, 408, 429 and 5xx are worth another attempt. */
export function isTransientWebhookError(error: unknown): boolean {
  if (!(error instanceof WebhookHttpError)) return true;
  return error.status >= 500 || error.status === 408 || error.status === 429;
}

/** 30s before attempt 3, then doubling (60s, 120s). */
export function backoffDelayMs(attempts: number): number {
  return WEBHOOK_BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 2);
}

function outcome(attempts: number, error: unknown, now: Date) {
  const dead =
    attempts >= MAX_WEBHOOK_ATTEMPTS || !isTransientWebhookError(error);
  return {
    attempts,
    status: dead ? "dead" : "pending",
    lastError: error instanceof Error ? error.message : String(error),
    nextAttemptAt: new Date(now.getTime() + backoffDelayMs(attempts)),
  };
}

function logDeadLetter(
  webhookId: string,
  eventType: string,
  attempts: number,
  lastError: string,
): void {
  logger.error("webhook delivery moved to dead-letter queue", {
    webhookId,
    eventType,
    attempts,
    lastError,
  });
}

/** Persist a delivery that failed at publish time. */
export async function enqueueFailedDelivery(
  webhookId: string,
  eventType: string,
  payload: string,
  attempts: number,
  error: unknown,
  now: Date = new Date(),
): Promise<void> {
  const state = outcome(attempts, error, now);
  await getPrismaClient().webhookDelivery.create({
    data: { webhookId, eventType, payload, ...state },
  });
  if (state.status === "dead") {
    logDeadLetter(webhookId, eventType, attempts, state.lastError);
  }
}

/**
 * Attempt every queued delivery that is due. Delivered rows are removed;
 * exhausted or permanently rejected rows stay with status `dead`.
 */
export async function processDueWebhookDeliveries(
  send: WebhookSender,
  now: Date = new Date(),
): Promise<void> {
  const prisma = getPrismaClient();
  const due = await prisma.webhookDelivery.findMany({
    where: { status: "pending", nextAttemptAt: { lte: now } },
    include: { webhook: { select: { url: true } } },
    orderBy: { nextAttemptAt: "asc" },
    take: BATCH_SIZE,
  });

  await Promise.allSettled(
    due.map(async (delivery) => {
      try {
        const response = await send(
          delivery.webhook.url,
          delivery.payload,
          delivery.eventType,
        );
        if (!response.ok) throw new WebhookHttpError(response.status);
      } catch (error: unknown) {
        const state = outcome(delivery.attempts + 1, error, now);
        await prisma.webhookDelivery.update({
          where: { id: delivery.id },
          data: state,
        });
        if (state.status === "dead") {
          logDeadLetter(
            delivery.webhookId,
            delivery.eventType,
            state.attempts,
            state.lastError,
          );
        }
        return;
      }
      await prisma.webhookDelivery.delete({ where: { id: delivery.id } });
    }),
  );
}

/** Poll the queue. Overlapping runs are skipped. Returns a stop function. */
export function startWebhookRetryWorker(
  send: WebhookSender,
  intervalMs = 10_000,
): () => void {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    void processDueWebhookDeliveries(send)
      .catch((error: unknown) => {
        logger.error("webhook retry worker failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        running = false;
      });
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
