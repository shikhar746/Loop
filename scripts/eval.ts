/**
 * Measures AI quality against the hand-labelled files in eval/. Never touches the database.
 *
 *   npm run eval                    score the saved answers again (no AI calls), e.g. after correcting labels
 *   npm run eval -- classify        classify every review, 1 per LLM call
 *   npm run eval -- classify 10     the same, 10 per call
 *   npm run eval -- search          embed the reviews and questions, then rank them
 *
 * AI answers are saved in eval/results/ as they arrive, so a run stopped by a rate limit continues where it left off.
 * An answer is reused only while the review text, prompt and theme list are unchanged. Add --fresh to ignore saved ones.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Papa from "papaparse";
import { z } from "zod";
import {
  EVAL_THEMES,
  cosineSimilarity,
  scoreClassification,
  scoreSearch,
  type LabelledQuestion,
  type LabelledReview,
  type Prediction,
} from "../eval/metrics";
import { AiOutputError, CLASSIFY_SYSTEM_PROMPT, classifyFeedback } from "../lib/ai";
import { CLASSIFY_BATCH_SYSTEM_PROMPT, classifyFeedbackBatch, planBatches } from "../lib/ai-batch";
import { env } from "../lib/env";
import { SENTIMENTS } from "../lib/validators/common";
import { ASK_TOP_K, MIN_SIMILARITY, embedTexts } from "../lib/search";

const EVAL_DIR = join(process.cwd(), "eval");
const RESULTS_DIR = join(EVAL_DIR, "results");
/** Free tiers allow a few requests per minute, so wait out a full minute before trying a failed call again. */
const RETRY_WAIT_MS = 61_000;
const MAX_TRIES = 4;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const hash = (...parts: string[]) => createHash("sha256").update(parts.join("\0")).digest("hex").slice(0, 16);
const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
const list = (cell: string) => cell.split(";").map((v) => v.trim()).filter(Boolean);

// ---- Labelled files ----

function readCsv(name: string): Record<string, string>[] {
  const parsed = Papa.parse<Record<string, string>>(readFileSync(join(EVAL_DIR, name), "utf8").replace(/^\ufeff/, ""), {
    header: true,
    skipEmptyLines: "greedy",
  });
  if (parsed.errors.length) throw new Error(`eval/${name}: ${parsed.errors[0].message} (row ${parsed.errors[0].row})`);
  return parsed.data;
}

function loadReviews(): LabelledReview[] {
  const themes = new Set<string>(EVAL_THEMES);
  const reviews = readCsv("reviews.csv").map((r) => ({
    id: r.id.trim(),
    kind: r.kind,
    content: r.content,
    sentiment: r.sentiment.trim().toUpperCase(),
    themes: list(r.themes),
    checked: Boolean(r.checked?.trim()),
  }));
  for (const r of reviews) {
    if (!(SENTIMENTS as readonly string[]).includes(r.sentiment)) throw new Error(`${r.id}: sentiment "${r.sentiment}" must be POS, NEU or NEG`);
    if (r.themes.length < 1 || r.themes.length > 3) throw new Error(`${r.id}: needs 1 to 3 themes, separated by ;`);
    const unknown = r.themes.find((t) => !themes.has(t));
    if (unknown) throw new Error(`${r.id}: "${unknown}" isn't one of the eval themes: ${EVAL_THEMES.join(", ")}`);
  }
  if (new Set(reviews.map((r) => r.id)).size !== reviews.length) throw new Error("eval/reviews.csv has a repeated id");
  return reviews;
}

function loadQuestions(reviews: LabelledReview[]): LabelledQuestion[] {
  const ids = new Set(reviews.map((r) => r.id));
  return readCsv("questions.csv").map((q) => {
    const relevant = list(q.relevant);
    const unknown = relevant.find((id) => !ids.has(id));
    if (unknown || relevant.length === 0) throw new Error(`${q.id}: ${unknown ? `no review ${unknown}` : "needs at least one matching review"}`);
    return { id: q.id.trim(), question: q.question, relevant, checked: Boolean(q.checked?.trim()) };
  });
}

// ---- Saved answers ----

const classifyFileSchema = z.object({
  type: z.literal("classify"),
  model: z.string(),
  perCall: z.number().int(),
  updatedAt: z.string(),
  answers: z.record(z.string(), z.object({ key: z.string(), answer: z.object({ sentiment: z.string(), themes: z.array(z.string()) }).nullable() })),
});
type ClassifyFile = z.infer<typeof classifyFileSchema>;

const searchFileSchema = z.object({
  type: z.literal("search"),
  model: z.string(),
  updatedAt: z.string(),
  key: z.string(),
  /** Question id → review ids, best first, as Ask LOOP would receive them. */
  results: z.record(z.string(), z.array(z.string())),
});

const model = env.AI_PROVIDER === "gemini" ? env.GEMINI_MODEL : env.ANTHROPIC_MODEL;
const today = () => new Date().toISOString().slice(0, 10);

function save(name: string, data: unknown) {
  mkdirSync(RESULTS_DIR, { recursive: true });
  writeFileSync(join(RESULTS_DIR, name), JSON.stringify(data, null, 1) + "\n");
}

const promptFor = (perCall: number) => (perCall === 1 ? CLASSIFY_SYSTEM_PROMPT : CLASSIFY_BATCH_SYSTEM_PROMPT);
const answerKey = (perCall: number, content: string) => hash(promptFor(perCall), EVAL_THEMES.join("|"), content);
const searchKey = (reviews: LabelledReview[], questions: LabelledQuestion[]) =>
  hash(String(ASK_TOP_K), String(MIN_SIMILARITY), ...reviews.map((r) => r.id + r.content), ...questions.map((q) => q.id + q.question));

/** Retries when the service is unavailable or rate limited; a wrong-shaped answer is a result, not an outage. */
async function withRetry<T>(label: string, fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof AiOutputError || attempt === MAX_TRIES) throw err;
      console.log(`  ${label}: service unavailable, waiting ${RETRY_WAIT_MS / 1000}s (try ${attempt} of ${MAX_TRIES})`);
      await sleep(RETRY_WAIT_MS);
    }
  }
}

// ---- Runs ----

async function runClassify(reviews: LabelledReview[], perCall: number, fresh: boolean) {
  const name = `classify-${model.replace(/[^\w.-]+/g, "_")}-${perCall}-per-call.json`;
  const path = join(RESULTS_DIR, name);
  const file: ClassifyFile =
    !fresh && existsSync(path)
      ? classifyFileSchema.parse(JSON.parse(readFileSync(path, "utf8")))
      : { type: "classify", model, perCall, updatedAt: today(), answers: {} };

  const todo = reviews.filter((r) => file.answers[r.id]?.key !== answerKey(perCall, r.content));
  const batches = perCall === 1 ? todo.map((r) => [r]) : planBatches(todo, perCall);
  console.log(`${model}, ${perCall} per call: ${todo.length} reviews to classify in ${batches.length} calls`);

  const themes = [...EVAL_THEMES];
  let next = 0;
  let stopped: unknown;
  async function worker() {
    while (next < batches.length && !stopped) {
      const index = next++;
      const batch = batches[index];
      let answers: Prediction[];
      try {
        const results = await withRetry(`call ${index + 1}`, async () =>
          perCall === 1
            ? [await classifyFeedback(batch[0].content, themes)]
            : classifyFeedbackBatch(batch.map((r) => r.content), themes, { strict: true }),
        );
        answers = results.map((r) => r && { sentiment: r.sentiment, themes: r.themes.map((t) => t.name) });
      } catch (err) {
        if (!(err instanceof AiOutputError)) {
          stopped = err;
          return;
        }
        answers = batch.map(() => null);
      }
      batch.forEach((r, i) => (file.answers[r.id] = { key: answerKey(perCall, r.content), answer: answers[i] }));
      file.updatedAt = today();
      save(name, file);
      if ((index + 1) % 10 === 0) console.log(`  ${index + 1} of ${batches.length} calls`);
    }
  }
  await Promise.all(Array.from({ length: env.AI_CONCURRENCY }, worker));
  if (stopped) throw new Error("The AI service stayed unavailable. Saved answers are kept: run the same command later to continue.");
}

async function runSearch(reviews: LabelledReview[], questions: LabelledQuestion[]) {
  console.log(`${env.EMBEDDING_MODEL}: embedding ${reviews.length} reviews and ${questions.length} questions`);
  const embed = async (texts: string[], type: "document" | "query") => {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += 8) {
      out.push(...(await withRetry(`${type} ${i + 1}`, () => embedTexts(texts.slice(i, i + 8), type))));
    }
    return out;
  };
  const docs = await embed(reviews.map((r) => r.content), "document");
  const queries = await embed(questions.map((q) => q.question), "query");
  const results = Object.fromEntries(
    questions.map((q, qi) => [
      q.id,
      reviews
        .map((r, ri) => ({ id: r.id, similarity: cosineSimilarity(queries[qi], docs[ri]) }))
        .sort((a, b) => b.similarity - a.similarity)
        .slice(0, ASK_TOP_K)
        .filter((r) => r.similarity >= MIN_SIMILARITY)
        .map((r) => r.id),
    ]),
  );
  save(`search-${env.EMBEDDING_MODEL}.json`, { type: "search", model: env.EMBEDDING_MODEL, updatedAt: today(), key: searchKey(reviews, questions), results });
}

// ---- Report ----

function report(reviews: LabelledReview[], questions: LabelledQuestion[]) {
  const checkedReviews = reviews.filter((r) => r.checked).length;
  const checkedQuestions = questions.filter((q) => q.checked).length;
  if (checkedReviews < reviews.length || checkedQuestions < questions.length) {
    console.log(
      `\nDRAFT LABELS: a person has checked ${checkedReviews} of ${reviews.length} reviews and ${checkedQuestions} of ${questions.length} questions.` +
        "\nDon't quote these numbers until all are checked (see eval/README.md).",
    );
  }

  const names = existsSync(RESULTS_DIR) ? readdirSync(RESULTS_DIR).filter((f) => f.endsWith(".json")).sort() : [];
  if (names.length === 0) console.log("\nNo saved answers yet. Run `npm run eval -- classify` first.");
  for (const name of names) {
    const raw: unknown = JSON.parse(readFileSync(join(RESULTS_DIR, name), "utf8"));
    const search = searchFileSchema.safeParse(raw);
    if (search.success) {
      const { data } = search;
      console.log(`\n${data.model}, search (${data.updatedAt})`);
      if (data.key !== searchKey(reviews, questions)) {
        console.log("  Out of date: the reviews, questions or search settings changed. Run `npm run eval -- search`.");
        continue;
      }
      const results = new Map(Object.entries(data.results));
      const s = scoreSearch(questions, results);
      console.log(`  Matching reviews found in the top ${ASK_TOP_K}: ${pct(s.recall)} (${s.found} of ${s.relevant})`);
      for (const q of questions) {
        const missed = q.relevant.filter((id) => !results.get(q.id)?.includes(id));
        if (missed.length) console.log(`    ${q.id} missed ${missed.join(", ")}: ${q.question}`);
      }
      continue;
    }

    const file = classifyFileSchema.parse(raw);
    const predictions = new Map<string, Prediction>();
    for (const r of reviews) {
      const saved = file.answers[r.id];
      if (saved?.key === answerKey(file.perCall, r.content)) predictions.set(r.id, saved.answer);
    }
    console.log(`\n${file.model}, ${file.perCall} per call (${file.updatedAt})`);
    if (predictions.size < reviews.length) {
      console.log(`  Incomplete: ${predictions.size} of ${reviews.length} answers. Run \`npm run eval -- classify ${file.perCall}\` to finish.`);
      continue;
    }
    const s = scoreClassification(reviews, predictions);
    console.log(`  Sentiment accuracy: ${pct(s.sentimentAccuracy)}`);
    console.log(`  Theme precision:    ${pct(s.themePrecision)}`);
    console.log(`  Theme recall:       ${pct(s.themeRecall)}`);
    if (s.unanswered) console.log(`  No usable answer:   ${s.unanswered}`);
    const kinds = [...new Set(reviews.map((r) => r.kind))].map((kind) => {
      const subset = reviews.filter((r) => r.kind === kind);
      return `${kind} ${Math.round(scoreClassification(subset, predictions).sentimentAccuracy * subset.length)}/${subset.length}`;
    });
    console.log(`  Sentiment right by kind: ${kinds.join(", ")}`);
    if (process.argv.includes("--mistakes")) {
      for (const r of reviews) {
        const p = predictions.get(r.id);
        const same = p && p.sentiment === r.sentiment && [...p.themes].sort().join() === [...r.themes].sort().join();
        if (!same) console.log(`    ${r.id} label ${r.sentiment} [${r.themes.join("; ")}], AI ${p ? `${p.sentiment} [${p.themes.join("; ")}]` : "no answer"}`);
      }
    }
  }
}

async function main() {
  const args = process.argv.slice(2);
  const [command = "score", size = "1"] = args.filter((a) => !a.startsWith("--"));
  const reviews = loadReviews();
  const questions = loadQuestions(reviews);

  if (command === "classify") {
    const perCall = Number(size);
    if (!Number.isInteger(perCall) || perCall < 1 || perCall > 25) throw new Error("Reviews per call must be a whole number from 1 to 25.");
    await runClassify(reviews, perCall, args.includes("--fresh"));
  } else if (command === "search") {
    await runSearch(reviews, questions);
  } else if (command !== "score") {
    throw new Error(`Unknown command "${command}". Use classify, search or score.`);
  }
  report(reviews, questions);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
