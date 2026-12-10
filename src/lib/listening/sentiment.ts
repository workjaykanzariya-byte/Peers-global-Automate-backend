export type SentimentLabel = "positive" | "neutral" | "negative";

const POSITIVE_WORDS = new Set([
  "good",
  "great",
  "awesome",
  "love",
  "excellent",
  "amazing",
  "best",
  "happy",
  "win",
  "helpful",
]);

const NEGATIVE_WORDS = new Set([
  "bad",
  "worst",
  "hate",
  "terrible",
  "awful",
  "broken",
  "slow",
  "bug",
  "fail",
  "issue",
]);

export function classifySentiment(text: string): SentimentLabel {
  const words = text.toLowerCase().split(/\W+/);
  let score = 0;
  for (const w of words) {
    if (POSITIVE_WORDS.has(w)) score += 1;
    if (NEGATIVE_WORDS.has(w)) score -= 1;
  }
  if (score > 0) return "positive";
  if (score < 0) return "negative";
  return "neutral";
}
