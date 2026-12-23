import { z } from "zod";
import { colorSchema, importIdsParamSchema, isoDate, isoDateEnd } from "./common";

export const themeListQuerySchema = z.object({
  from: isoDate.optional(),
  to: isoDateEnd.optional(),
});
export type ThemeListQuery = z.infer<typeof themeListQuerySchema>;

export const createThemeSchema = z.object({
  name: z.string().trim().min(1, "is required").max(40, "must be 40 characters or fewer"),
  description: z.string().trim().max(300).optional(),
  color: colorSchema.optional(),
});
export type CreateThemeInput = z.infer<typeof createThemeSchema>;

export const updateThemeSchema = z
  .object({
    name: z.string().trim().min(1).max(40).optional(),
    description: z.string().trim().max(300).nullable().optional(),
    color: colorSchema.optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), { message: "Provide at least one field to update." });
export type UpdateThemeInput = z.infer<typeof updateThemeSchema>;

export const TREND_PERIODS = ["7d", "30d", "90d"] as const;
export const TREND_BUCKETS = ["day", "week"] as const;

export const trendsQuerySchema = z
  .object({
    period: z.enum(TREND_PERIODS).default("30d"),
    bucket: z.enum(TREND_BUCKETS).default("day"),
    // A custom range replaces the preset period; both ends are needed.
    from: isoDate.optional(),
    to: isoDateEnd.optional(),
    importIds: importIdsParamSchema.optional(),
  })
  .refine((v) => Boolean(v.from) === Boolean(v.to), { message: "Provide both from and to.", path: ["to"] })
  .refine((v) => !v.from || !v.to || v.to >= v.from, { message: "to must not be before from", path: ["to"] })
  .refine((v) => !v.from || !v.to || v.to.getTime() - v.from.getTime() <= 366 * 86_400_000, {
    message: "range can be at most one year",
    path: ["to"],
  });
export type TrendsQuery = z.infer<typeof trendsQuerySchema>;
