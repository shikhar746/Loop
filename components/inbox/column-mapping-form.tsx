"use client";

import { Info, Sparkles } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { applyMapping, IMPORT_FIELDS, type DraftMapping, type ImportField, type ImportPreview } from "@/lib/csv-mapping";
import { channelLabel } from "@/lib/format";
import type { Channel } from "@/lib/types";
import { CHANNELS } from "@/lib/validators/common";
import { importRowSchema } from "@/lib/validators/feedback";

const FIELD_LABELS: Record<ImportField, string> = {
  content: "Feedback text",
  channel: "Channel",
  customer_label: "Customer",
  created_at: "Date",
};

// Radix Select can't hold an empty value, and "col:" keeps this from clashing with a real column name.
const NONE = "none";
const toValue = (column: string | null) => (column === null ? NONE : `col:${column}`);
const fromValue = (value: string) => (value === NONE ? null : value.slice(4));

const INTRO: Record<ImportPreview["source"], string> = {
  known: "We matched these columns by name. Check them before importing.",
  ai: "AI suggested these columns. Check them before importing.",
  manual: "We couldn't tell which column holds the feedback. Choose it below.",
};

/** Lets the analyst confirm or change which CSV column feeds each field, with a live sample of the result. */
export function ColumnMappingForm({
  preview,
  mapping,
  onMappingChange,
  defaultChannel,
  onDefaultChannelChange,
  disabled,
}: {
  preview: ImportPreview;
  mapping: DraftMapping;
  onMappingChange: (mapping: DraftMapping) => void;
  defaultChannel: Channel;
  onDefaultChannelChange: (channel: Channel) => void;
  disabled: boolean;
}) {
  function choose(field: ImportField, column: string | null) {
    const next = { ...mapping };
    // A column feeds one field only: picking it here takes it from wherever it was.
    if (column !== null) for (const f of IMPORT_FIELDS) if (next[f] === column) next[f] = null;
    next[field] = column;
    onMappingChange(next);
  }

  const used = new Set(Object.values(mapping));
  const extras = preview.headers.filter((h) => !used.has(h));
  const problems = mapping.content
    ? [
        ...new Set(
          preview.sampleRows.flatMap((row) => {
            const r = importRowSchema.safeParse(applyMapping(row, mapping, defaultChannel));
            return r.success ? [] : r.error.issues.map((i) => i.message);
          }),
        ),
      ]
    : [];

  return (
    <div className="space-y-4">
      <p className="flex items-start gap-2 text-sm text-muted-foreground" role="status">
        {preview.source === "ai" ? (
          <Sparkles className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
        ) : (
          <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        )}
        {INTRO[preview.source]}
      </p>

      <div className="space-y-3">
        {IMPORT_FIELDS.map((field) => {
          const column = mapping[field];
          const sample = column === null ? null : preview.sampleRows.map((r) => r[column]).find((v) => v);
          return (
            <div key={field} className="grid gap-1.5 sm:grid-cols-[8rem_minmax(0,1fr)] sm:items-start sm:gap-3">
              <Label htmlFor={`map-${field}`} className="sm:pt-3">
                {FIELD_LABELS[field]}
                {field === "content" && <span className="text-xs text-muted-foreground"> (required)</span>}
              </Label>
              <div className="min-w-0 space-y-1.5">
                <Select value={toValue(column)} onValueChange={(v) => choose(field, fromValue(v))} disabled={disabled}>
                  <SelectTrigger id={`map-${field}`} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>{field === "content" ? "Choose a column" : "Not in this file"}</SelectItem>
                    {preview.headers.map((h) => (
                      <SelectItem key={h} value={toValue(h)}>
                        {h}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {column !== null && (
                  <p className="truncate text-xs text-muted-foreground">
                    {sample ? <>Example: {sample}</> : "Empty in the first rows"}
                  </p>
                )}
                {field === "channel" && column === null && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Label htmlFor="default-channel" className="text-xs font-normal text-muted-foreground">
                      Use for every row
                    </Label>
                    <Select
                      value={defaultChannel}
                      onValueChange={(v) => onDefaultChannelChange(v as Channel)}
                      disabled={disabled}
                    >
                      <SelectTrigger id="default-channel" className="w-44">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {CHANNELS.map((c) => (
                          <SelectItem key={c} value={c}>
                            {channelLabel(c)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {extras.length > 0 && (
        <p className="break-words text-xs text-muted-foreground">
          Also saved with each row: {extras.slice(0, 8).join(", ")}
          {extras.length > 8 && ` and ${extras.length - 8} more`}
        </p>
      )}

      {problems.length > 0 && (
        <Alert variant="destructive">
          <Info className="size-4" aria-hidden="true" />
          <AlertDescription>
            <p>Some of the first rows won&apos;t import with these columns:</p>
            <ul className="mt-1 list-disc pl-4">
              {problems.slice(0, 3).map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
}
