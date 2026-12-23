"use client";

import { useState } from "react";
import { FileClock, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/app/confirm-dialog";
import { EmptyState } from "@/components/app/empty-state";
import { ErrorState } from "@/components/app/error-state";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { getImports, paths, undoImport } from "@/lib/api-client";
import { formatDateTime, formatNumber } from "@/lib/format";
import { useApi } from "@/lib/hooks/use-api";
import { toastError } from "@/lib/notify";
import type { ImportListItem, Paginated } from "@/lib/types";

const PAGE_SIZE = 10;

const itemCount = (n: number) => `${formatNumber(n)} ${n === 1 ? "item" : "items"}`;

/** Past CSV uploads with an undo per file. `onUndone` lets the caller refresh its feedback list. */
export function ImportsDialog({ onUndone }: { onUndone: () => void }) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [toUndo, setToUndo] = useState<ImportListItem | null>(null);
  const query = { page, pageSize: PAGE_SIZE };
  const { data, error, loading, refetch } = useApi<Paginated<ImportListItem>>(open ? paths.imports(query) : null, (signal) =>
    getImports(query, signal),
  );

  async function undo() {
    if (!toUndo) return false;
    try {
      await undoImport(toUndo.id);
      toast.success(`Import undone. ${itemCount(toUndo.feedbackCount)} removed.`);
      if (data?.items.length === 1 && page > 1) setPage(page - 1);
      else refetch({ silent: true });
      onUndone();
      return true;
    } catch (err) {
      toastError(err);
      return false;
    }
  }

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) setPage(1);
        }}
      >
        <DialogTrigger asChild>
          <Button variant="ghost">
            <FileClock aria-hidden="true" />
            Imports
          </Button>
        </DialogTrigger>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle className="font-display text-2xl">Imports</DialogTitle>
            <DialogDescription>CSV files added to this workspace. Undo one to remove all of its feedback.</DialogDescription>
          </DialogHeader>

          {error && !data ? (
            <ErrorState error={error} onRetry={() => refetch()} />
          ) : loading || !data ? (
            <div className="space-y-3">
              {Array.from({ length: 3 }, (_, i) => (
                <Skeleton key={i} className="h-14 w-full" />
              ))}
            </div>
          ) : data.items.length === 0 ? (
            <EmptyState icon={FileClock} title="No imports yet" description="Files you import from now on are listed here." />
          ) : (
            <>
              <ul className="max-h-[50vh] divide-y divide-border overflow-y-auto rounded-lg border border-border">
                {data.items.map((item) => (
                  <li key={item.id} className="flex items-center gap-3 p-3">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium" title={item.fileName}>
                        {item.fileName}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {itemCount(item.feedbackCount)} · {formatDateTime(item.createdAt)}
                        {item.uploadedBy ? ` · ${item.uploadedBy.name}` : ""}
                      </p>
                    </div>
                    <Button variant="outline" size="sm" onClick={() => setToUndo(item)} aria-label={`Undo import of ${item.fileName}`}>
                      <Undo2 aria-hidden="true" />
                      Undo
                    </Button>
                  </li>
                ))}
              </ul>
              {data.totalPages > 1 && (
                <div className="flex items-center justify-between text-sm text-muted-foreground">
                  <Button variant="ghost" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                    Newer
                  </Button>
                  <span>
                    Page {data.page} of {data.totalPages}
                  </span>
                  <Button variant="ghost" size="sm" disabled={page >= data.totalPages} onClick={() => setPage(page + 1)}>
                    Older
                  </Button>
                </div>
              )}
            </>
          )}
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={toUndo !== null}
        onOpenChange={(next) => !next && setToUndo(null)}
        title="Undo this import?"
        confirmLabel="Undo import"
        onConfirm={undo}
        description={
          toUndo && (
            <>
              <p>
                This permanently deletes {itemCount(toUndo.feedbackCount)} added by “{toUndo.fileName}”, with their themes and
                search data.
              </p>
              {toUndo.triagedCount > 0 && (
                <p className="font-medium text-foreground">
                  {formatNumber(toUndo.triagedCount)} of them {toUndo.triagedCount === 1 ? "was" : "were"} already marked reviewed
                  or actioned.
                </p>
              )}
              <p>Saved reports keep the quotes they already use. You can import the file again afterwards.</p>
            </>
          )
        }
      />
    </>
  );
}
