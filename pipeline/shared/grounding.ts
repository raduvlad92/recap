/** Deterministic checks that run before any AI check. Ported from the current
 * pipeline's video-recap-grounding.ts and tightened: a number or currency in a
 * takeaway must appear in its cited text, and a distinctive name must appear in
 * the video. ck4 (8 December) removed the false alarms measured on 23 live
 * videos: qualifier and unit synonyms, model numbers, acronyms, and names the
 * video gives outside the cited segments. */

import type { Segment } from './types';

const WORDS = /[\p{L}\p{M}\p{N}]+/gu;

/** Units as they appear in text, longest first so "GHz" wins over "Hz". */
const UNIT_WORDS = String.raw`frames\s+per\s+second|milliamp[\s-]*hours?|nanometers?|millimeters?|centimeters?|kilometers?|meters?|milliseconds?|seconds?|minutes?|hours?|gigahertz|megahertz|kilohertz|hertz|gigabytes?|megabytes?|terabytes?|kilowatts?|watts?|volts?|inches|inch|nits?|cores?|threads?|degrees?|GHz|MHz|kHz|Hz|mAh|kWh|Wh|kW|GB|MB|TB|nm|mm|cm|km|ms|fps|W|V`;

/** Different spellings of one unit, after lower-casing and dropping a plural s. */
const UNIT_SYNONYMS: Record<string, string> = {
  hertz: 'hz', kilohertz: 'khz', megahertz: 'mhz', gigahertz: 'ghz', gigabyte: 'gb', megabyte: 'mb', terabyte: 'tb',
  watt: 'w', kilowatt: 'kw', volt: 'v', inche: 'inch', millisecond: 'ms', nanometer: 'nm', millimeter: 'mm',
  centimeter: 'cm', kilometer: 'km', meter: 'm', 'frames per second': 'fps', 'milliamp-hour': 'mah', 'milliamp hour': 'mah',
  'milliamphour': 'mah', nit: 'nit',
};

/** Generic role, technology and unit terms: descriptors, not named entities. */
const GENERIC = new Set(['ceo', 'cfo', 'cto', 'coo', 'gpu', 'gpus', 'cpu', 'cpus', 'ai', 'pc', 'pcs', 'tv', 'os', 'api', 'apis', 'ram', 'ssd', 'ssds',
  'hdd', 'vr', 'ar', 'llm', 'llms', 'fps', 'hdmi', 'usb', 'oled', 'lcd', 'led', 'ip', 'ui', 'app', 'apps', 'faq', 'ok', 'q1', 'q2', 'q3', 'q4',
  'hz', 'khz', 'mhz', 'ghz', 'gb', 'mb', 'tb', 'kb', 'mah', 'wh', 'kwh', 'nm', 'ms', 'ppi', 'dpi', 'hdr', 'sdr', 'l1', 'l2', 'l3',
  'ddr4', 'ddr5', 'pcie', 'nvme', '4k', '8k', '720p', '1080p', '1440p', '2160p']);

/** A number glued to a unit ("90W", "500Hz") is a quantity, not a name. */
const GLUED_QUANTITY = new RegExp(String.raw`^\d+(?:${UNIT_WORDS})$`, 'iu');

const squash = (value: string) => (value.match(WORDS) ?? []).join('').toLowerCase();

/** Capitalised words in the claim that the quote lacks: distinctive ones
 * (RTX, M4, iPhone) anywhere, ordinary ones only mid-sentence. Case-insensitive
 * because automatic captions often lower-case names, and space-insensitive
 * because captions split names ("Gamers Nexus" for "GamersNexus"). */
export function missingNames(claim: string, quote: string): string[] {
  const quoteWords = new Set((quote.match(WORDS) ?? []).map(w => w.toLowerCase()));
  const squashed = squash(quote);
  const missing = new Set<string>();
  for (const match of claim.matchAll(WORDS)) {
    const word = match[0];
    const lower = word.toLowerCase();
    const generic = GENERIC.has(lower) || (lower.endsWith('s') && GENERIC.has(lower.slice(0, -1))) || GLUED_QUANTITY.test(word);
    if (!/\p{Lu}/u.test(word) || word.length < 2 || generic || quoteWords.has(lower) || squashed.includes(lower)) continue;
    const distinctive = /\p{Lu}.*\p{Lu}|\p{L}.*\p{N}|\p{N}.*\p{L}|^\p{Ll}+\p{Lu}/u.test(word);
    const before = claim.slice(0, match.index).trimEnd();
    const midSentence = before !== '' && !/[.!?:;"“(]$/u.test(before);
    if (distinctive || midSentence) missing.add(word);
  }
  return [...missing];
}

const SMALL_WORDS = new Set(['of', 'and', 'the', 'for', 'to', 'in', 'on', '&']);

/** True when an all-caps name of three to six letters is the initials of
 * consecutive capitalised words in the text ("BIS" for "Bureau of Industry and Security"). */
export function isAcronymOf(name: string, text: string): boolean {
  if (!/^\p{Lu}{3,6}$/u.test(name)) return false;
  const words = text.match(WORDS) ?? [];
  const target = name.toLowerCase();
  for (let start = 0; start < words.length; start++) {
    if (words[start]![0] !== name[0]) continue;
    let initials = '';
    for (let i = start; i < words.length && initials.length < target.length; i++) {
      const word = words[i]!;
      if (i > start && SMALL_WORDS.has(word.toLowerCase())) continue;
      if (!/^\p{Lu}/u.test(word)) break;
      initials += word[0]!.toLowerCase();
      if (!target.startsWith(initials)) break;
    }
    if (initials === target) return true;
  }
  return false;
}

// A quantity with its attached qualifier, scale, unit and subset wording.
const NUMERIC = new RegExp([
  String.raw`(?<![\p{L}\p{N}])(?:(?<limit>up\s+to|at\s+(?:least|most)|(?:no\s+)?(?:more|less|fewer|greater)\s+than|in\s+excess\s+of|upwards\s+of|close\s+to|just\s+(?:over|under|shy\s+of)|nearly|almost|about|around|approximately|roughly|like|over|above|under|below|between)\s+(?:an?\s+)?)?`,
  String.raw`(?<currency>[$€£¥]\s*)?(?<amount>[+-]?\d+(?:[,.]\d+)*)(?<scale>\s*(?:%|(?:percent|per\s+cent|thousand|million|billion|trillion)\b))?`,
  String.raw`(?<unit>[\s-]*(?:${UNIT_WORDS})\b)?`,
  String.raw`(?<subset>\s+of\s+which(?:\s+includes?\b)?|\s+or\s+(?:more|less|fewer)\b)?(?!\d)`,
].join(''), 'giu');

/** Qualifiers that mean the same thing share one name. */
const LIMIT_SYNONYMS: Record<string, string> = {
  'no less than': 'at least', 'no fewer than': 'at least', 'no more than': 'at most',
  over: 'more than', above: 'more than', 'greater than': 'more than', 'in excess of': 'more than', 'upwards of': 'more than', 'just over': 'more than',
  under: 'less than', below: 'less than', 'fewer than': 'less than',
  around: 'about', approximately: 'about', roughly: 'about', 'close to': 'about',
  almost: 'nearly', 'just under': 'nearly', 'just shy of': 'nearly',
};

const norm = (value?: string) => value?.trim().toLowerCase().replace(/\s+/gu, ' ').replace(/^-/, '').trim() || undefined;

/** "1,299" → "1299"; "+5" → "5"; decimals kept. */
export function normalizeAmount(amount: string): string {
  const unsigned = amount.replace(/^\+/, '');
  return /^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(unsigned) ? unsigned.replace(/,/g, '') : unsigned;
}

export interface NumericPhrase { amount: string; limit?: string; scale?: string; unit?: string; subset?: string; model?: string }

const NOT_A_MODEL_NAME = new Set(['in', 'on', 'at', 'by', 'for', 'from', 'since', 'until', 'of', 'the', 'a', 'an', 'and', 'or', 'but', 'with',
  'after', 'before', 'to', 'than', 'only', 'just', 'all', 'its', 'his', 'her', 'their', 'our', 'your', 'my', 'top', 'about', 'around',
  'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december',
  'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']);

/** "Signature 27", "LMZ 1200", "RTX 5090": a bare whole number right after a
 * capitalised name is part of that name. Returns the name, or undefined. */
function modelName(value: string, index: number, phrase: NumericPhrase): string | undefined {
  if (phrase.limit || phrase.scale || phrase.unit || phrase.subset || !/^\d+$/.test(phrase.amount)) return undefined;
  const before = /(?:^|[\s(“"])([\p{L}][\p{L}\p{N}]*)[\s-]$/u.exec(value.slice(Math.max(0, index - 40), index));
  const word = before?.[1];
  if (!word || !/\p{Lu}/u.test(word) || NOT_A_MODEL_NAME.has(word.toLowerCase())) return undefined;
  const distinctive = /\p{Lu}.*\p{Lu}|\p{L}.*\p{N}|^\p{Ll}+\p{Lu}/u.test(word);
  const lead = value.slice(0, index - word.length - 1).trimEnd();
  const midSentence = lead !== '' && !/[.!?:;"“(]$/u.test(lead);
  return distinctive || midSentence ? `${word} ${phrase.amount}` : undefined;
}

export function numericPhrases(value: string): NumericPhrase[] {
  const out: NumericPhrase[] = [];
  for (const match of value.matchAll(NUMERIC)) {
    const g = match.groups!;
    // A number glued to capitals or digits that are not a unit ("9950X3D", "4K", "27QS", "10-Q") is part of a
    // name; lower-case endings ("1440p", "3x", "5070-class") stay numbers.
    const rest = /^-?([\p{L}\p{N}]+)/u.exec(value.slice(match.index + match[0].length))?.[1];
    if (!g.unit && !g.scale && rest && /^\p{L}/u.test(rest) && /[\p{Lu}\p{N}]/u.test(rest)) continue;
    const phrase: NumericPhrase = { amount: normalizeAmount(g.amount!) };
    const limit = norm(g.limit);
    if (limit) phrase.limit = LIMIT_SYNONYMS[limit] ?? limit;
    const scale = norm(g.scale);
    if (scale) phrase.scale = scale === 'percent' || scale === 'per cent' ? '%' : scale;
    const unit = norm(g.unit);
    if (unit) {
      const single = unit.length > 3 ? unit.replace(/s$/, '') : unit;
      phrase.unit = UNIT_SYNONYMS[unit] ?? UNIT_SYNONYMS[single] ?? single;
    }
    const subset = norm(g.subset);
    if (subset) phrase.subset = subset;
    const model = g.currency ? undefined : modelName(value, match.index + match[0].indexOf(g.amount!), phrase);
    if (model) phrase.model = model;
    out.push(phrase);
  }
  return out;
}

const SMALL = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
const TENS: Record<string, string> = { '30': 'thirty', '40': 'forty', '50': 'fifty', '60': 'sixty', '70': 'seventy', '80': 'eighty', '90': 'ninety', '100': 'hundred' };

/** True when the quote spells the amount as a word (captions often do for small numbers). */
function spelledInQuote(amount: string, quote: string): boolean {
  const word = /^\d+$/.test(amount) ? (Number(amount) <= 20 ? SMALL[Number(amount)] : TENS[amount]) : undefined;
  return !!word && new RegExp(`(?<![\\p{L}])${word}(?![\\p{L}])`, 'iu').test(quote);
}

/** A claim's qualifier matches the quote's when they mean the same. A claim may
 * hedge ("about") a figure the quote states plainly or as "nearly", and spoken
 * "like 30 bucks" reads as either "about 30" or "30". */
function sameLimit(claim?: string, quote?: string): boolean {
  const c = claim === 'like' ? 'about' : claim;
  if (c === quote) return true;
  if (quote === 'like') return c === undefined || c === 'about';
  return c === 'about' && (quote === undefined || quote === 'nearly');
}

/** Numbers missing from the quote, or cited with a different qualifier, scale
 * or unit. Model numbers ("Signature 27") are names and are checked as names. */
export function numberProblems(claim: string, quote: string): string[] {
  const source = numericPhrases(quote);
  const problems: string[] = [];
  for (const phrase of numericPhrases(claim)) {
    if (phrase.model) continue;
    const cited = source.filter(s => s.amount === phrase.amount);
    if (!cited.length) {
      if (!spelledInQuote(phrase.amount, quote)) problems.push(`number ${phrase.amount} is not in the cited text`);
      continue;
    }
    // Units differ only when both sides name one: captions often garble or drop a unit word.
    const same = cited.some(s => sameLimit(phrase.limit, s.limit) && s.scale === phrase.scale && s.subset === phrase.subset
      && (!s.unit || !phrase.unit || s.unit === phrase.unit));
    if (!same) problems.push(`number ${phrase.amount} has a different qualifier, scale or unit than the cited text`);
  }
  return [...new Set(problems)];
}

const CURRENCIES: Array<[string, RegExp]> = [
  ['dollar', /\$|\bdollars?\b|\busd\b|\bbucks\b/iu],
  ['euro', /€|\beuros?\b|\beur\b/iu],
  ['pound', /£|\bpounds?\s+sterling\b|\bgbp\b|\bquid\b/iu],
  ['yen', /¥|\byen\b|\bjpy\b/iu],
];

/** A currency in the claim must be in the quote too (no guessed currencies). */
export function currencyProblems(claim: string, quote: string): string[] {
  return CURRENCIES.filter(([, pattern]) => pattern.test(claim) && !pattern.test(quote))
    .map(([name]) => `currency (${name}) is not in the cited text`);
}

/** Names in the claim (including model numbers) that are not in the text and are not its acronyms. */
function absentNames(claim: string, text: string): string[] {
  const squashed = squash(text);
  const models = numericPhrases(claim).flatMap(p => p.model && !squashed.includes(squash(p.model)) ? [p.model] : []);
  const names = missingNames(claim, text).filter(name => !isAcronymOf(name, text)
    && !models.some(model => model.split(' ')[0] === name));
  return [...new Set([...names, ...models])];
}

/** Numbers and currency must be in the cited quote itself. Names may also come
 * from `nameContext` (nearby segments, the video title, the channel name),
 * because the speaker often says "it" where the takeaway names the subject. */
export function takeawayRuleProblems(text: string, quote: string, nameContext = ''): string[] {
  return [
    ...absentNames(text, nameContext ? quote + ' ' + nameContext : quote).map(name => `name "${name}" is not in or near the cited text`),
    ...numberProblems(text, quote),
    ...currencyProblems(text, quote),
  ];
}

/** A name the takeaway uses that the video gives outside the cited text. */
export interface NamedElsewhere { name: string; segment: number; snippet: string }

export interface TakeawayRules { problems: string[]; elsewhere: NamedElsewhere[] }

/** Up to `radius` characters either side of the first mention of `name` in `text`. */
export function snippetAround(text: string, name: string, radius = 90): string {
  const words = name.split(/\s+/).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const at = text.search(new RegExp(words.join('[\\s\\W]*'), 'iu'));
  const center = at < 0 ? 0 : at;
  const start = Math.max(0, center - radius), end = Math.min(text.length, center + name.length + radius);
  return (start > 0 ? '…' : '') + text.slice(start, end).trim() + (end < text.length ? '…' : '');
}

/** ck4 rules. Numbers and currency must be in the cited quote. A name must be
 * in the quote, the nearby context, or somewhere else in the transcript; names
 * found only elsewhere are returned so the AI check can see where the video
 * gives them. A name the video never gives fails. */
export function takeawayRules(text: string, quote: string, nameContext: string, segments: readonly Segment[]): TakeawayRules {
  const problems: string[] = [];
  const elsewhere: NamedElsewhere[] = [];
  for (const name of absentNames(text, quote + ' ' + nameContext)) {
    const found = segments.find(segment => absentNames(`x ${name}`, segment.text).length === 0);
    const same = found && elsewhere.find(e => e.segment === found.i);
    if (same) same.name += `, ${name}`;
    else if (found) elsewhere.push({ name, segment: found.i, snippet: snippetAround(found.text, name) });
    else problems.push(`name "${name}" is not in the video`);
  }
  return { problems: [...problems, ...numberProblems(text, quote), ...currencyProblems(text, quote)], elsewhere };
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
