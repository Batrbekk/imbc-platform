import { ApiError } from "@/lib/api";

/**
 * P1-12: `503 busy` means a lock wait exceeded its bound — the read is safe to repeat. Two quiet retries
 * (0.5 s, 1 s) before the page shows its error with «Повторить»; every other failure is shown at once.
 */
export const retryBusyRead = (failures: number, error: unknown) =>
  failures < 2 && error instanceof ApiError && error.status === 503;
export const busyRetryDelay = (attempt: number) => 500 * 2 ** attempt;
