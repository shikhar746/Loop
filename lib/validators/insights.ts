import { z } from "zod";
import { importIdsSchema, isoDate, isoDateEnd } from "./common";

export const askSchema = z
  .object({
    question: z.string().trim().min(3, "must be at least 3 characters").max(500, "must be 500 characters or fewer"),
    // Optional: answer only from these files and dates.
    importIds: importIdsSchema.optional(),
    from: isoDate.optional(),
    to: isoDateEnd.optional(),
  })
  .refine((v) => !v.from || !v.to || v.to >= v.from, { message: "to must not be before from", path: ["to"] });
export type AskInput = z.infer<typeof askSchema>;

export type AskCitation = {
  id: string;
  content: string;
  channel: string;
  customerLabel: string | null;
  createdAt: string;
  similarity: number;
};

export type AskResponse = {
  answer: string;
  citations: AskCitation[];
  insufficientEvidence: boolean;
};
