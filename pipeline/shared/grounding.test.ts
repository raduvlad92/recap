import { describe, expect, it } from 'vitest';
import { currencyProblems, isAcronymOf, keywordRuleProblems, missingNames, normalizeAmount, numberProblems, takeawayRuleProblems, takeawayRules } from './grounding';

describe('numbers', () => {
  it('normalizes thousands separators', () => {
    expect([normalizeAmount('1,299'), normalizeAmount('1299'), normalizeAmount('+5'), normalizeAmount('1.5')]).toEqual(['1299', '1299', '5', '1.5']);
  });

  it('accepts numbers present in the quote, including spelled small numbers', () => {
    expect(numberProblems('The base model costs $1,299.', 'The base model starts at 1299 dollars.')).toEqual([]);
    expect(numberProblems('Intel cut 5 product lines.', 'Intel is cutting five product lines.')).toEqual([]);
    expect(numberProblems('The RTX 5070 launches in March.', 'Nvidia says the RTX 5070 launches in March.')).toEqual([]);
  });

  it('rejects invented numbers', () => {
    expect(numberProblems('Prices rise 20%.', 'Prices are going up a lot.')).toEqual(['number 20 is not in the cited text']);
  });

  it('rejects dropped or changed qualifiers, scale and units', () => {
    expect(numberProblems('The panel reaches 1000 nits.', 'It reaches up to 1000 nits.')).toHaveLength(1);
    expect(numberProblems('Revenue was 2 million.', 'Revenue was 2 billion.')).toHaveLength(1);
    expect(numberProblems('It has up to 32 GB.', 'It has up to 32 GB of memory.')).toEqual([]);
  });
});

describe('names and currency', () => {
  it('flags distinctive or mid-sentence names missing from the quote', () => {
    expect(missingNames('The company says AMD will ship it.', 'They say it ships soon.')).toEqual(['AMD']);
    expect(missingNames('Nvidia says it ships soon.', 'nvidia says it ships soon')).toEqual([]);
    expect(missingNames('Prices go up for Apple buyers.', 'prices go up')).toEqual(['Apple']);
    expect(missingNames('Prices go up next month.', 'prices go up next month')).toEqual([]);
  });

  it('rejects a guessed currency', () => {
    expect(currencyProblems('It costs €499.', 'It costs 499.')).toEqual(['currency (euro) is not in the cited text']);
    expect(currencyProblems('It costs $499.', 'It costs 499 dollars.')).toEqual([]);
  });

  it('combines the takeaway rules', () => {
    expect(takeawayRuleProblems('Valve says the Steam Deck 2 costs $599.', 'Valve says the Steam Deck 2 costs 599 dollars.')).toEqual([]);
    expect(takeawayRuleProblems('Valve says the Steam Deck 2 costs $699.', 'Valve says the Steam Deck 2 costs 599 dollars.')).toEqual(['number 699 is not in the cited text']);
  });
});

describe('keywords', () => {
  it('needs a verbatim, whole-word match in a cited segment', () => {
    expect(keywordRuleProblems('Steam Deck', ['The new Steam  Deck is here.'])).toEqual([]);
    expect(keywordRuleProblems('AMD', ['Lambda functions'])).toHaveLength(1);
    expect(keywordRuleProblems('Intel', ['nothing here', 'INTEL announced'])).toEqual([]);
    expect(keywordRuleProblems(' ', ['x'])).toEqual(['empty keyword']);
  });
});

describe('name rule false alarms seen in the first live run (5 December)', () => {
  it('ignores single letters, generic terms and split spellings', () => {
    expect(missingNames('The new USB-C dock costs less.', 'the new usb dock costs less')).toEqual([]);
    expect(missingNames('The CEO said GPU prices will fall.', 'he said graphics card prices will fall')).toEqual([]);
    expect(missingNames('GamersNexus tested the case.', 'here at gamers nexus we tested the case')).toEqual([]);
  });
  it('still flags real names that are missing', () => {
    expect(missingNames('The EU fined Meta.', 'regulators fined the company')).toEqual(['EU', 'Meta']);
  });
});

describe('ck4 false alarms seen on 23 live videos (8 December)', () => {
  it('treats qualifier synonyms as the same qualifier', () => {
    expect(numberProblems('The merger would have been worth over $3 trillion.', 'worth in excess of $3 trillion')).toEqual([]);
    expect(numberProblems('Investments rose from under $300 million.', 'from investing less than $300 million')).toEqual([]);
    expect(numberProblems('Nvidia rose about 31%.', 'Nvidia itself jumped around 31% on Monday')).toEqual([]);
    expect(numberProblems('It tracks over 100,000 GPUs.', 'it already tracks more than 100,000 data center GPUs')).toEqual([]);
    expect(numberProblems('Nvidia guaranteed up to $105 billion.', 'has guaranteed up to a $105 billion of lease payments')).toEqual([]);
    expect(numberProblems('It costs about 30 bucks.', "And it's like 30 bucks.")).toEqual([]);
    expect(numberProblems('It costs 30 bucks.', "And it's like 30 bucks.")).toEqual([]);
    expect(numberProblems('Prices fell 12 percent.', 'prices fell 12%')).toEqual([]);
  });

  it('lets a claim hedge a plain figure but not drop or change a qualifier', () => {
    expect(numberProblems('About 75% of the space is in use.', 'We are only really using 75% of the building')).toEqual([]);
    expect(numberProblems('It is used 75% of the time.', 'It is used about 75% of the time.')).toHaveLength(1);
    expect(numberProblems('It reaches over 1000 nits.', 'It reaches up to 1000 nits.')).toHaveLength(1);
    expect(numberProblems('It has under 20 ports.', 'It has over 20 ports.')).toHaveLength(1);
  });

  it('accepts unit spellings and caption-garbled units, but not a different unit', () => {
    expect(numberProblems('It refreshes at up to 500 Hz.', 'boasts up to 500 hertz')).toEqual([]);
    expect(numberProblems('It has 128 megabytes of L3 cache.', '128 mgabytes of level three cache')).toEqual([]);
    expect(numberProblems('Pixel response is 50 ms.', 'the 50 millisecond pixel response time')).toEqual([]);
    expect(numberProblems('The panel is 22 inches.', 'even the size, 22 in, not huge')).toEqual([]);
    expect(numberProblems('It peaks at 500 nits.', 'it peaks at 500 hertz')).toHaveLength(1);
  });

  it('reads model numbers as names and keeps real quantities strict', () => {
    expect(numberProblems('The Motorola Signature 27 starts at $1,600.', 'And it starts at $1,600.')).toEqual([]);
    expect(numberProblems('Bjorn picked the 9950X3D.', 'the Ryzen 9 9950 X3D')).toEqual([]);
    expect(numberProblems('Nvidia delayed its 10-Q.', 'Nvidia delayed its 10Q filing')).toEqual([]);
    expect(numberProblems('It launches in 2027.', 'It launches next year.')).toEqual(['number 2027 is not in the cited text']);
    expect(numberProblems('It launches in December 2027.', 'It launches next year.')).toEqual(['number 2027 is not in the cited text']);
    expect(numberProblems('It runs at 1440p.', 'It runs at 1080p.')).toEqual(['number 1440 is not in the cited text']);
    expect(takeawayRuleProblems('The Motorola Signature 28 is great.', 'The Motorola Signature 27 is great.')).toEqual(['name "Signature 28" is not in or near the cited text']);
  });

  it('accepts acronyms of capitalised words in the text', () => {
    expect(isAcronymOf('BIS', 'So, the Bureau of Industry and Security can audit it')).toBe(true);
    expect(isAcronymOf('EU', 'every unit')).toBe(false);
    expect(isAcronymOf('FTC', 'the first time customer')).toBe(false);
    expect(takeawayRuleProblems('BIS can audit each GPU.', 'the Bureau of Industry and Security can audit it')).toEqual([]);
  });

  it('treats "bucks" as dollars', () => {
    expect(currencyProblems('It costs $170.', 'the final price should be 170 bucks')).toEqual([]);
  });

  it('finds names elsewhere in the video and fails names the video never gives', () => {
    const segments = [
      { i: 1, start: 0, text: 'This is the Kodak Slide Tag, made with Reedo.' },
      { i: 2, start: 5, text: 'Nothing about it here.' },
      { i: 3, start: 9, text: 'Nothing here either.' },
      { i: 4, start: 12, text: 'Okay, sorry. It is $34.99, not $30.' },
    ];
    const ok = takeawayRules('The Kodak Slide Tag costs $34.99.', segments[3]!.text, '', segments);
    expect(ok.problems).toEqual([]);
    expect(ok.elsewhere.map(e => [e.name, e.segment])).toEqual([['Kodak, Slide, Tag', 1]]);
    expect(ok.elsewhere[0]!.snippet).toContain('Kodak Slide Tag');
    expect(takeawayRules('The Hisense Slide Tag costs $34.99.', segments[3]!.text, '', segments).problems).toEqual(['name "Hisense" is not in the video']);
    expect(takeawayRules('The Kodak Slide Tag costs $39.99.', segments[3]!.text, '', segments).problems).toEqual(['number 39.99 is not in the cited text']);
  });
});
