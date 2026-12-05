import { describe, expect, it } from 'vitest';
import { currencyProblems, keywordRuleProblems, missingNames, normalizeAmount, numberProblems, takeawayRuleProblems } from './grounding';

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
