/** Deterministic checks that run before any AI check. Ported from the current
 * pipeline's video-recap-grounding.ts and tightened: a number, currency or
 * distinctive name in a takeaway must appear in its cited text. */

const WORDS = /[\p{L}\p{M}\p{N}]+/gu;

/** Generic role and technology terms: descriptors, not named entities. */
const GENERIC = new Set(['ceo', 'cfo', 'cto', 'coo', 'gpu', 'gpus', 'cpu', 'cpus', 'ai', 'pc', 'pcs', 'tv', 'os', 'api', 'apis', 'ram', 'ssd', 'ssds',
  'hdd', 'vr', 'ar', 'llm', 'llms', 'fps', 'hdmi', 'usb', 'oled', 'lcd', 'led', 'ip', 'ui', 'app', 'apps', 'faq', 'ok', 'q1', 'q2', 'q3', 'q4']);

/** Capitalised words in the claim that the quote lacks: distinctive ones
 * (RTX, M4, iPhone) anywhere, ordinary ones only mid-sentence. Case-insensitive
 * because automatic captions often lower-case names, and space-insensitive
 * because captions split names ("Gamers Nexus" for "GamersNexus"). */
export function missingNames(claim: string, quote: string): string[] {
  const quoteWords = new Set((quote.match(WORDS) ?? []).map(w => w.toLowerCase()));
  const squashed = (quote.match(WORDS) ?? []).join('').toLowerCase();
  const missing = new Set<string>();
  for (const match of claim.matchAll(WORDS)) {
    const word = match[0];
    const lower = word.toLowerCase();
    const generic = GENERIC.has(lower) || (lower.endsWith('s') && GENERIC.has(lower.slice(0, -1)));
    if (!/\p{Lu}/u.test(word) || word.length < 2 || generic || quoteWords.has(lower) || squashed.includes(lower)) continue;
    const distinctive = /\p{Lu}.*\p{Lu}|\p{L}.*\p{N}|\p{N}.*\p{L}|^\p{Ll}+\p{Lu}/u.test(word);
    const before = claim.slice(0, match.index).trimEnd();
    const midSentence = before !== '' && !/[.!?:;"“(]$/u.test(before);
    if (distinctive || midSentence) missing.add(word);
  }
  return [...missing];
}

// A quantity with its attached qualifier, scale, unit and subset wording.
const NUMERIC = new RegExp([
  String.raw`(?<![\p{L}\p{N}])(?:(?<limit>up\s+to|at\s+(?:least|most)|(?:no\s+)?(?:more|less|fewer)\s+than|nearly|almost|about|around|approximately|roughly|over|under|between)\s+)?`,
  String.raw`(?:[$€£¥]\s*)?(?<amount>[+-]?\d+(?:[,.]\d+)*)(?<scale>\s*(?:%|(?:percent|thousand|million|billion|trillion)\b))?`,
  String.raw`(?<unit>[\s-]*(?:nits?|inches|inch|hertz|hours?|minutes?|seconds?|watts?|volts?|millimeters?|centimeters?|meters?|kilometers?|gigabytes?|megabytes?|terabytes?|GHz|MHz|Hz|GB|MB|TB|fps|frames\s+per\s+second|cores?|threads?)\b)?`,
  String.raw`(?<subset>\s+of\s+which(?:\s+includes?\b)?|\s+or\s+(?:more|less|fewer)\b)?(?!\d)`,
].join(''), 'giu');

const norm = (value?: string) => value?.trim().toLowerCase().replace(/\s+/gu, ' ').replace(/^-/, '') || undefined;

/** "1,299" → "1299"; "+5" → "5"; decimals kept. */
export function normalizeAmount(amount: string): string {
  const unsigned = amount.replace(/^\+/, '');
  return /^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(unsigned) ? unsigned.replace(/,/g, '') : unsigned;
}

export interface NumericPhrase { amount: string; limit?: string; scale?: string; unit?: string; subset?: string }

export function numericPhrases(value: string): NumericPhrase[] {
  return Array.from(value.matchAll(NUMERIC), ({ groups }) => {
    const g = groups!;
    const phrase: NumericPhrase = { amount: normalizeAmount(g.amount!) };
    for (const key of ['limit', 'scale', 'unit', 'subset'] as const) {
      const v = norm(g[key]);
      if (v) phrase[key] = key === 'unit' ? v.replace(/s$/, '') : v;
    }
    return phrase;
  });
}

const SMALL = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
const TENS: Record<string, string> = { '30': 'thirty', '40': 'forty', '50': 'fifty', '60': 'sixty', '70': 'seventy', '80': 'eighty', '90': 'ninety', '100': 'hundred' };

/** True when the quote spells the amount as a word (captions often do for small numbers). */
function spelledInQuote(amount: string, quote: string): boolean {
  const word = /^\d+$/.test(amount) ? (Number(amount) <= 20 ? SMALL[Number(amount)] : TENS[amount]) : undefined;
  return !!word && new RegExp(`(?<![\\p{L}])${word}(?![\\p{L}])`, 'iu').test(quote);
}

/** Numbers missing from the quote, or cited with a different qualifier, scale or unit. */
export function numberProblems(claim: string, quote: string): string[] {
  const source = numericPhrases(quote);
  const problems: string[] = [];
  for (const phrase of numericPhrases(claim)) {
    const cited = source.filter(s => s.amount === phrase.amount);
    if (!cited.length) {
      if (!spelledInQuote(phrase.amount, quote)) problems.push(`number ${phrase.amount} is not in the cited text`);
      continue;
    }
    const same = cited.some(s => s.limit === phrase.limit && s.scale === phrase.scale && s.subset === phrase.subset
      && (s.unit === phrase.unit || !phrase.unit));
    if (!same) problems.push(`number ${phrase.amount} has a different qualifier, scale or unit than the cited text`);
  }
  return [...new Set(problems)];
}

const CURRENCIES: Array<[string, RegExp]> = [
  ['dollar', /\$|\bdollars?\b|\busd\b/iu],
  ['euro', /€|\beuros?\b|\beur\b/iu],
  ['pound', /£|\bpounds?\s+sterling\b|\bgbp\b|\bquid\b/iu],
  ['yen', /¥|\byen\b|\bjpy\b/iu],
];

/** A currency in the claim must be in the quote too (no guessed currencies). */
export function currencyProblems(claim: string, quote: string): string[] {
  return CURRENCIES.filter(([, pattern]) => pattern.test(claim) && !pattern.test(quote))
    .map(([name]) => `currency (${name}) is not in the cited text`);
}

/** Numbers and currency must be in the cited quote itself. Names may also come
 * from `nameContext` (nearby segments, the video title, the channel name),
 * because the speaker often says "it" where the takeaway names the subject. */
export function takeawayRuleProblems(text: string, quote: string, nameContext = ''): string[] {
  return [
    ...missingNames(text, nameContext ? quote + ' ' + nameContext : quote).map(name => `name "${name}" is not in or near the cited text`),
    ...numberProblems(text, quote),
    ...currencyProblems(text, quote),
  ];
}

const simplify = (value: string) => value.normalize('NFKC').replace(/[’‘]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim().toLowerCase();
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The keyword must appear word for word in at least one cited segment. */
export function keywordRuleProblems(name: string, segmentTexts: readonly string[]): string[] {
  const needle = simplify(name);
  if (!needle) return ['empty keyword'];
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escape(needle)}(?![\\p{L}\\p{N}])`, 'u');
  return segmentTexts.some(text => pattern.test(simplify(text))) ? [] : [`"${name}" does not appear in its cited segments`];
}
