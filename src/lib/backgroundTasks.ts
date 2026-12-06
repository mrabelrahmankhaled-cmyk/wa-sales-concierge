import { after } from "next/server";
import { logSafe, safeErrorCode } from "./safeLog";

const pending = new Set<Promise<void>>();

/**
 * Schedules work to run after the HTTP response is sent, via Next.js 15 `after()`.
 *
 * Outside a Next.js request scope (unit tests, scripts) `after()` throws synchronously; the task then
 * runs fire-and-forget and is tracked so tests can `await flushBackgroundTasks()`.
 */
export function scheduleBackgroundTask(task: () => Promise<unknown>, label = "background_task"): void {
  const run = async () => {
    try {
      await task();
    } catch (error) {
      logSafe("error", label, { status: "failed", errorCode: safeErrorCode(error) });
    }
  };

  try {
    after(run);
    return;
  } catch {
    // Not inside a request scope — fall through.
  }

  const promise = run().finally(() => pending.delete(promise));
  pending.add(promise);
}

/** Awaits every task scheduled outside a request scope (test helper). */
export async function flushBackgroundTasks(): Promise<void> {
  while (pending.size > 0) {
    await Promise.all([...pending]);
  }
}
