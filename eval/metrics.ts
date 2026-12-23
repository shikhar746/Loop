// Pure scoring functions for scripts/eval.ts: no network, no database.

/** The themes offered to the AI during an eval. Fixed, so results don't depend on the order reviews are processed. */
export const EVAL_THEMES = [
  "AI Features",
  "Billing",
  "Customer Support",
  "Integrations & SSO",
  "Mobile Experience",
  "Notifications",
  "Onboarding",
  "Overall Experience",
  "Performance",
  "Reporting & Export",
] as const;

export type LabelledReview = { id: string; kind: string; content: string; sentiment: string; themes: string[]; checked: boolean };
export type LabelledQuestion = { id: string; question: string; relevant: string[]; checked: boolean };
/** null: the AI gave no usable answer, which counts as wrong. */
export type Prediction = { sentiment: string; themes: string[] } | null;

export type ClassificationScore = {
  reviews: number;
  unanswered: number;
  sentimentAccuracy: number;
  /** Of the themes the AI assigned, the share that are right. */
  themePrecision: number;
  /** Of the themes that should be assigned, the share the AI found. */
  themeRecall: number;
};

const ratio = (part: number, whole: number) => (whole === 0 ? 0 : part / whole);
const norm = (theme: string) => theme.trim().toLowerCase();

/** Theme counts are pooled over all reviews, so a review with three themes weighs more than one with a single theme. */
export function scoreClassification(reviews: LabelledReview[], predictions: ReadonlyMap<string, Prediction>): ClassificationScore {
  let unanswered = 0;
  let sentimentRight = 0;
  let correct = 0;
  let predicted = 0;
  let expected = 0;
  for (const review of reviews) {
    const want = new Set(review.themes.map(norm));
    expected += want.size;
    const p = predictions.get(review.id) ?? null;
    if (!p) {
      unanswered += 1;
      continue;
    }
    if (p.sentiment === review.sentiment) sentimentRight += 1;
    const got = new Set(p.themes.map(norm));
    predicted += got.size;
    correct += [...got].filter((t) => want.has(t)).length;
  }
  return {
    reviews: reviews.length,
    unanswered,
    sentimentAccuracy: ratio(sentimentRight, reviews.length),
    themePrecision: ratio(correct, predicted),
    themeRecall: ratio(correct, expected),
  };
}

export type SearchScore = { questions: number; found: number; relevant: number; recall: number };

/** Share of the known matching reviews that the search returned, pooled over all questions. */
export function scoreSearch(questions: LabelledQuestion[], results: ReadonlyMap<string, string[]>): SearchScore {
  let found = 0;
  let relevant = 0;
  for (const q of questions) {
    const got = new Set(results.get(q.id) ?? []);
    relevant += q.relevant.length;
    found += q.relevant.filter((id) => got.has(id)).length;
  }
  return { questions: questions.length, found, relevant, recall: ratio(found, relevant) };
}

export function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return ratio(dot, Math.sqrt(na) * Math.sqrt(nb));
}
