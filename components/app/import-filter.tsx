"use client";

import { useState } from "react";
import { Check, ChevronsUpDown, Files } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { getImports, paths } from "@/lib/api-client";
import { formatNumber } from "@/lib/format";
import { useApi } from "@/lib/hooks/use-api";
import type { ImportListItem, Paginated } from "@/lib/types";
import { cn } from "@/lib/utils";
import { MAX_SELECTED_FILES, NO_FILE } from "@/lib/validators/common";

const QUERY = { page: 1, pageSize: 100 };

/** "All feedback", one file's name, or a count. */
export function importFilterLabel(value: string[], files: Pick<ImportListItem, "id" | "fileName">[] = []): string {
  if (value.length === 0) return "All feedback";
  if (value.length === 1) {
    return value[0] === NO_FILE ? "Not from a file" : (files.find((f) => f.id === value[0])?.fileName ?? "1 file");
  }
  const count = value.filter((id) => id !== NO_FILE).length;
  const text = `${count} ${count === 1 ? "file" : "files"}`;
  return count < value.length ? `${text} + not from a file` : text;
}

/** Multi-select of CSV imports. An empty `value` means all feedback. */
export function ImportFilter({
  value,
  onChange,
  className,
  id,
}: {
  value: string[];
  onChange: (importIds: string[]) => void;
  className?: string;
  id?: string;
}) {
  const [open, setOpen] = useState(false);
  // The names are only needed once the list is open or a file is selected.
  const needed = open || value.some((v) => v !== NO_FILE);
  const { data, error, loading, refetch } = useApi<Paginated<ImportListItem>>(needed ? paths.imports(QUERY) : null, (signal) =>
    getImports(QUERY, signal),
  );
  const files = data?.items ?? [];
  const label = importFilterLabel(value, files);
  const full = value.length >= MAX_SELECTED_FILES;

  const toggle = (item: string) => onChange(value.includes(item) ? value.filter((v) => v !== item) : [...value, item]);
  const check = (on: boolean) => <Check className={cn(on ? "opacity-100" : "opacity-0")} aria-hidden="true" />;

  return (
    // modal: otherwise the list can't be scrolled inside a dialog
    <Popover open={open} onOpenChange={setOpen} modal>
      <PopoverTrigger asChild>
        <Button
          id={id}
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-label={`Files: ${label}`}
          className={cn("justify-between font-normal", value.length === 0 && "text-muted-foreground", className)}
        >
          <span className="flex min-w-0 items-center gap-2">
            <Files aria-hidden="true" />
            <span className="truncate">{label}</span>
          </span>
          <ChevronsUpDown className="opacity-60" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-72 p-0" align="start">
        <Command>
          <CommandInput placeholder="Search files…" />
          <CommandList>
            <CommandEmpty>No files found.</CommandEmpty>
            <CommandGroup>
              <CommandItem value="__all" onSelect={() => onChange([])}>
                {check(value.length === 0)}
                All feedback
              </CommandItem>
              <CommandItem value="__none not from a file" disabled={full && !value.includes(NO_FILE)} onSelect={() => toggle(NO_FILE)}>
                {check(value.includes(NO_FILE))}
                Not from a file
              </CommandItem>
            </CommandGroup>
            {files.length > 0 && (
              <>
                <CommandSeparator />
                <CommandGroup heading="Files">
                  {files.map((f) => (
                    <CommandItem
                      key={f.id}
                      value={`${f.fileName} ${f.id}`}
                      disabled={full && !value.includes(f.id)}
                      onSelect={() => toggle(f.id)}
                    >
                      {check(value.includes(f.id))}
                      <span className="truncate">{f.fileName}</span>
                      <span className="ml-auto font-mono text-xs text-muted-foreground tabular">{formatNumber(f.feedbackCount)}</span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              </>
            )}
          </CommandList>
        </Command>
        {loading && !data && <p className="border-t border-border p-3 text-xs text-muted-foreground">Loading files…</p>}
        {error && (
          <div className="flex items-center justify-between gap-2 border-t border-border p-2 pl-3 text-xs text-destructive">
            Couldn&apos;t load files.
            <Button variant="ghost" size="sm" onClick={() => refetch()}>
              Retry
            </Button>
          </div>
        )}
        {data && data.items.length === 0 && (
          <p className="border-t border-border p-3 text-xs text-muted-foreground">No CSV files imported yet.</p>
        )}
        {data && data.total > data.items.length && (
          <p className="border-t border-border p-3 text-xs text-muted-foreground">Showing the newest {data.items.length} files.</p>
        )}
      </PopoverContent>
    </Popover>
  );
}
