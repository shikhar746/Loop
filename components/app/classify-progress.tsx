import { Sparkles } from "lucide-react";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import { formatNumber } from "@/lib/format";

/** "Classifying 24 of 60…" with a progress bar, announced politely to screen readers. */
export function ClassifyProgress({
  done,
  total,
  resumesAt,
  className,
}: {
  done: number;
  total: number;
  /** Set while paused by a rate limit. */
  resumesAt?: Date | null;
  className?: string;
}) {
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  return (
    <div className={cn("surface flex flex-col gap-2 px-4 py-3", className)} role="status" aria-live="polite">
      <div className="flex items-center justify-between gap-3 text-sm">
        <span className="flex items-center gap-2 font-medium">
          <Sparkles className="size-4 animate-pulse text-primary motion-reduce:animate-none" aria-hidden="true" />
          {resumesAt ? (
            <span className="tabular">
              {total > 0 ? `Paused at ${formatNumber(done)} of ${formatNumber(total)}.` : "Paused: tagging limit reached."} Continues at{" "}
              {resumesAt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}; keep this tab open.
            </span>
          ) : total > 0 ? (
            <span className="tabular">
              Classifying {formatNumber(done)} of {formatNumber(total)}…
            </span>
          ) : (
            "Looking for unclassified feedback…"
          )}
        </span>
        <span className="font-mono text-xs text-muted-foreground tabular">{pct}%</span>
      </div>
      <Progress value={pct} aria-label="Classification progress" className="h-1.5 bg-muted" />
    </div>
  );
}
