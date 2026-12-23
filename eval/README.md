# Measuring AI quality

`npm run eval` compares the AI's answers with labels checked by a person. It needs the AI keys in `.env`, but no database.

| Command | What it does | AI calls |
|---|---|---|
| `npm run eval` | Scores the saved answers again | 0 |
| `npm run eval -- classify` | Tags all 150 reviews, 1 per call | 150 |
| `npm run eval -- classify 10` | Tags all 150 reviews, 10 per call | 15, plus retries |
| `npm run eval -- search` | Runs the 20 questions through the search | 22 embedding calls |

Add `--mistakes` to list every review where the AI and the label differ. Answers are saved in `eval/results/`, so a
run stopped by a rate limit continues when you repeat the command.

## Checking the labels

**An AI drafted the labels in both files, and a person read and approved them without changes on 23 December 2026.**
People tend to agree with a draft they can see, so the scores may be a little high.

To check them again, or after adding rows, open `reviews.csv` and `questions.csv` in Excel or Google Sheets. For each row, read the text and decide on your own
answer before looking at the draft. Fix the label if you disagree, then put `x` in the `checked` column. Save as CSV
(UTF-8), and run `npm run eval`. It makes no AI calls, so you can repeat it as often as you like.

**Sentiment** is the customer's main point, not their politeness:

- `NEG`: something is broken, missing or annoying
- `POS`: they are pleased, even if they add a small wish
- `NEU`: a question, a request without a complaint, or evenly balanced

**Themes** are 1 to 3 names from this list, separated by `;`. Only add a second theme if the review is really about both.

`AI Features`, `Billing`, `Customer Support`, `Integrations & SSO`, `Mobile Experience`, `Notifications`, `Onboarding`,
`Overall Experience`, `Performance`, `Reporting & Export`

**Questions:** `relevant` lists every review that helps answer the question, 12 at most, because Ask LOOP reads 12.

## What the numbers don't show

- The reviews are invented, not from real customers. Replace them with real ones when you can.
- With 150 reviews, one review is 0.7 points. A gap of 2 points between two runs can be chance.
- The search score compares every embedding exactly. It doesn't include errors from the database's approximate index.
- The AI may only use the ten themes above. The app also lets it create new ones, which isn't measured.
