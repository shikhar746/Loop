"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { processPending, toApiError } from "@/lib/api-client";
import { toastError } from "@/lib/notify";

export type ClassifyLoopState = { running: boolean; done: number; total: number; failed: number; resumesAt: Date | null };

const MAX_BATCHES = 250;
/** The server's tagging window is 10 minutes; anything much longer isn't worth waiting for. */
const MAX_WAIT_SECONDS = 15 * 60;

/**
 * Calls POST /api/feedback/process-pending (10 items per call) until `remaining` is 0.
 * At a rate limit it waits as long as the server asks, then carries on.
 * `onBatch` runs after every batch (e.g. a silent table refetch); `onFinish` once at the end.
 */
export function useClassifyLoop({ onBatch, onFinish }: { onBatch?: () => void; onFinish?: () => void } = {}) {
  const [state, setState] = useState<ClassifyLoopState>({ running: false, done: 0, total: 0, failed: 0, resumesAt: null });
  const runningRef = useRef(false);
  const mountedRef = useRef(true);
  const callbacks = useRef({ onBatch, onFinish });
  callbacks.current = { onBatch, onFinish };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const run = useCallback(async () => {
    if (runningRef.current) return;
    runningRef.current = true;
    let total = 0;
    let processed = 0;
    let failed = 0;
    let stalls = 0;
    setState({ running: true, done: 0, total: 0, failed: 0, resumesAt: null });

    try {
      for (let i = 0; i < MAX_BATCHES && mountedRef.current; i++) {
        let r;
        try {
          r = await processPending();
        } catch (err) {
          const wait = toApiError(err).retryAfterSeconds;
          if (wait === null || wait > MAX_WAIT_SECONDS) throw err;
          i -= 1; // a refused batch doesn't count
          const until = Date.now() + (wait + 1) * 1000;
          setState((s) => ({ ...s, resumesAt: new Date(until) }));
          while (mountedRef.current && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 1000));
          continue;
        }
        processed += r.processed;
        failed += r.failed;
        total = Math.max(total, processed + failed + r.remaining);
        if (mountedRef.current) setState({ running: true, done: processed + failed, total, failed, resumesAt: null });
        callbacks.current.onBatch?.();
        if (r.remaining === 0) break;
        // Nothing moved twice in a row (e.g. only cooling-down FAILED items left): stop instead of spinning.
        stalls = r.processed === 0 && r.failed === 0 ? stalls + 1 : 0;
        if (stalls >= 2) break;
      }
      if (!mountedRef.current) return; // left the page before it finished: don't claim it did
      if (total === 0) toast.success("Nothing to classify. Everything is up to date.");
      else if (failed > 0)
        toast.warning(`Classified ${processed} of ${total}. ${failed} need review and will be retried.`);
      else toast.success(`Classified ${processed} feedback item${processed === 1 ? "" : "s"}.`);
    } catch (err) {
      toastError(err, { retry: () => void run() });
    } finally {
      runningRef.current = false;
      if (mountedRef.current) setState((s) => ({ ...s, running: false, resumesAt: null }));
      callbacks.current.onFinish?.();
    }
  }, []);

  return { ...state, run };
}
