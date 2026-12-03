import type { RecapPoint } from './recap-quality';

const words = /[\p{L}\p{M}\p{N}]+/gu;

/** Catch spelling changes and obvious names locally. The independent checker
 * handles ambiguous sentence starts, lowercase names and complete identities. */
function quoteNamesMatch({ text, evidenceQuote }: RecapPoint): boolean {
 const quoteWords = new Set(evidenceQuote.match(words));
 const matches = text.matchAll(words);
 for (const match of matches) {
  const word = match[0];
  if (quoteWords.has(word) || !/\p{Lu}/u.test(word)) continue;
  const distinctive = /\p{Lu}.*\p{Lu}|\p{L}.*\p{N}/u.test(word);
  const preceding = text.slice(0, match.index).trimEnd();
  if (distinctive || /^\p{Lu}/u.test(word) && preceding && !/[.!?]$/u.test(preceding)) return false;
 }
 return true;
}

// Match the quantity with its immediately attached limit, scale and subset
// wording. Qualification that is expressed elsewhere is for the checker.
const numericPhrase = new RegExp([
 String.raw`(?<![\p{L}\p{N}])(?:(?<limit>up\s+to|at\s+(?:least|most)|(?:no\s+)?(?:more|less|fewer)\s+than|nearly|almost|about|around|approximately|roughly|over|under|between)\s+)?`,
 String.raw`(?:[$€£]\s*)?(?<amount>[+-]?\d+(?:[,.]\d+)*)(?<scale>\s*(?:%|(?:percent|thousand|million|billion|trillion)\b))?`,
 String.raw`(?<unit>[\s-]*(?:nits?|inches|inch|hertz|hours?|minutes?|seconds?|watts?|volts?|millimeters?|centimeters?|meters?|kilometers?|gigabytes?|megabytes?|GHz|MHz|Hz|GB|MB|TB)\b)?`,
 String.raw`(?<subset>\s+of\s+which(?:\s+includes?\b)?|\s+or\s+(?:more|less|fewer)\b)?(?!\d)`,
].join(''),'giu');

const normalizePhrase = (phrase?: string) => phrase?.trim().toLowerCase().replace(/\s+/gu, ' ');

function numericPhrases(value: string) {
 return Array.from(value.matchAll(numericPhrase), ({groups}) => {
  const { amount, limit, scale, unit, subset } = groups!;
  return { amount, limit: normalizePhrase(limit), scale: normalizePhrase(scale), unit: normalizePhrase(unit?.replace(/^-/,'')), subset: normalizePhrase(subset) };
 });
}

function quoteQuantitiesMatch(point: RecapPoint): boolean {
 const source = numericPhrases(point.evidenceQuote);
 return numericPhrases(point.text).every(claim => {
  const cited = source.filter(phrase => phrase.amount === claim.amount);
  // Existing structural quote validation handles numeric spelling, currency
  // and identifiers. Here only enforce qualifiers on known cited quantities.
  return !cited.length || cited.some(phrase => phrase.limit === claim.limit && phrase.scale === claim.scale
   && phrase.unit === claim.unit && phrase.subset === claim.subset);
 });
}

/** Use a complete quoted sentence to restore a dropped quantity qualifier.
 * Its content still goes through structural and independent verification. */
export function groundVideoRecapPoint(point: RecapPoint): RecapPoint | null {
 if (!quoteNamesMatch(point)) return null;
 if (quoteQuantitiesMatch(point)) return point;
 const amounts = numericPhrases(point.text).map(phrase => phrase.amount).sort();
 const sentences = new Intl.Segmenter('en', {granularity:'sentence'}).segment(point.evidenceQuote);
 for (const {segment} of sentences) {
  const text = segment.trim();
  if (!/[.!]$/u.test(text)) continue;
  const quotedAmounts = numericPhrases(text).map(phrase => phrase.amount).sort();
  if (quotedAmounts.length === amounts.length && amounts.every((amount, index) => amount === quotedAmounts[index])) return {...point,text};
 }
 return null;
}
