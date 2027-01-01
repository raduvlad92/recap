import { describe, expect, it } from 'vitest';
import { startRun, youtubeTranscriptInput } from './apify';
import { Db, eq, inList } from './db';
import { mapLimit, backoffMs } from './log';
import { callJson, creditStop, estimateCallUsd, OpenRouterError, providerDetail } from './openrouter';
import { isSegmentArray, parseCaptions, quoteFor, renderSegments, sha256Hex, toSegments } from './segments';
import { parseMessage } from './types';

describe('parseMessage', () => {
  it('accepts the three message shapes and nothing else', () => {
    expect(parseMessage({ v: 1, type: 'video.found', videoId: 'aaaaaaaaaaa' })).toEqual({ v: 1, type: 'video.found', videoId: 'aaaaaaaaaaa' });
    expect(parseMessage({ v: 1, type: 'drafts.ready', videoId: 'aaaaaaaaaaa', kind: 'keywords', version: 'kw1' })).not.toBeNull();
    expect(parseMessage({ v: 1, type: 'video.found', videoId: 'short' })).toBeNull();
    expect(parseMessage({ v: 1, type: 'video.found', videoId: 'aaaaaaaaaaa', extra: 1 })).toBeNull();
    expect(parseMessage({ v: 2, type: 'video.found', videoId: 'aaaaaaaaaaa' })).toBeNull();
    expect(parseMessage({ v: 1, type: 'drafts.ready', videoId: 'aaaaaaaaaaa', kind: 'other', version: 'kw1' })).toBeNull();
  });
});

describe('Db', () => {
  it('sends service-role headers and representation preferences', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const db = new Db('https://zlfdqzabsfndifxiqguo.supabase.co/', 'secret', {
      fetcher: (async (url: string, init: RequestInit) => { calls.push({ url, init }); return new Response('[{"video_id":"aaaaaaaaaaa"}]'); }) as unknown as typeof fetch,
    });
    const rows = await db.insert('pipeline_videos', [{ video_id: 'aaaaaaaaaaa' }], { onConflict: 'video_id', ignoreDuplicates: true });
    expect(rows).toEqual([{ video_id: 'aaaaaaaaaaa' }]);
    expect(calls[0]!.url).toBe('https://zlfdqzabsfndifxiqguo.supabase.co/rest/v1/pipeline_videos?on_conflict=video_id');
    expect(calls[0]!.init.headers).toMatchObject({ apikey: 'secret', authorization: 'Bearer secret', prefer: 'resolution=ignore-duplicates,return=representation' });
  });

  it('reports failures with status and reason', async () => {
    const db = new Db('https://zlfdqzabsfndifxiqguo.supabase.co', 'secret', {
      fetcher: (async () => new Response('{"message":"permission denied"}', { status: 401 })) as unknown as typeof fetch,
    });
    await expect(db.select('pipeline_videos', 'select=video_id')).rejects.toThrow(/HTTP 401.*permission denied/);
  });

  it('refuses other hosts, unfiltered updates and unsafe filters', () => {
    expect(() => new Db('https://example.com', 'k')).toThrow();
    const db = new Db('https://zlfdqzabsfndifxiqguo.supabase.co', 'k');
    expect(() => db.update('pipeline_videos', '', {})).toThrow();
    expect(() => inList('video_id', ['a,b'])).toThrow();
    expect(eq('name', 'a b')).toBe('name=eq.a%20b');
  });
});

describe('captions and segments', () => {
  const srt = `1
00:00:01,000 --> 00:00:03,500
The base model starts at <i>1,299</i> dollars.

2
00:00:03,500 --> 00:00:05,000
The base model starts at <i>1,299</i> dollars.

3
00:00:05,000 --> 00:00:07,000
It ships on March 4 &amp; later in Europe.
`;
  it('parses cues, strips markup and drops repeated lines', () => {
    expect(parseCaptions(srt)).toEqual([
      { start: 1, end: 5, text: 'The base model starts at 1,299 dollars.' },
      { start: 5, end: 7, text: 'It ships on March 4 & later in Europe.' },
    ]);
  });

  it('builds numbered segments and exact quotes', () => {
    const segments = toSegments(parseCaptions(srt), 20, 600);
    expect(segments).toEqual([
      { i: 1, start: 1, text: 'The base model starts at 1,299 dollars.' },
      { i: 2, start: 5, text: 'It ships on March 4 & later in Europe.' },
    ]);
    expect(renderSegments(segments)).toBe('[1] The base model starts at 1,299 dollars.\n[2] It ships on March 4 & later in Europe.');
    expect(quoteFor(segments, 1, 2)).toBe('The base model starts at 1,299 dollars. It ships on March 4 & later in Europe.');
    expect(quoteFor(segments, 2, 3)).toBeNull();
    expect(isSegmentArray(segments)).toBe(true);
    expect(isSegmentArray([{ i: 2, start: 0, text: 'x' }])).toBe(false);
  });

  it('caps segment length at the cue boundary', () => {
    const cues = Array.from({ length: 10 }, (_, n) => ({ start: n, end: n + 1, text: 'word '.repeat(20).trim() }));
    const segments = toSegments(cues, 300, 250);
    expect(segments.every(s => s.text.length <= 250)).toBe(true);
    expect(segments.map(s => s.i)).toEqual(segments.map((_, n) => n + 1));
  });

  it('hashes text', async () => {
    expect(await sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('openrouter', () => {
  const reply = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
  const call = { apiKey: 'k', model: 'm', system: 's', user: 'u', schemaName: 'x', schema: { type: 'object' }, maxTokens: 100 };

  it('returns the parsed value, generation ID and charged cost', async () => {
    const result = await callJson<{ ok: boolean }>({ ...call, fetcher: reply({
      id: 'gen-1', model: 'm', provider: 'P', usage: { cost: 0.0123, prompt_tokens: 10, completion_tokens: 5 },
      choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }],
    }) });
    expect(result).toEqual({ value: { ok: true }, generationId: 'gen-1', model: 'm', provider: 'P', costUsd: 0.0123, promptTokens: 10, completionTokens: 5 });
  });

  it('keeps the cost when the answer is unusable', async () => {
    const error = await callJson({ ...call, fetcher: reply({ id: 'gen-2', usage: { cost: 0.01 }, choices: [{ finish_reason: 'length', message: { content: '{' } }] }) })
      .catch(e => e as OpenRouterError);
    expect(error).toBeInstanceOf(OpenRouterError);
    expect(error).toMatchObject({ code: 'length', costUsd: 0.01, generationId: 'gen-2' });
  });

  it('marks a credit-limit stop', async () => {
    const error = (await callJson({ ...call, fetcher: reply({ error: { code: 402, message: 'Insufficient credits' } }, 402) }).catch(e => e)) as OpenRouterError;
    expect(error.budgetStop).toBe(true);
  });

  // OpenRouter's real answer on 30 December 2026, for a 4.8 MB reel with $0.78 left on the key.
  const videoRefusal = 'This request requires at least $1.00 in balance for video. To increase, visit https://openrouter.ai/workspaces/default/keys/5280731f4f3c and adjust the key\'s monthly limit';
  const keyStatus = (remaining: number | null, resetsAt = '2027-01-01T00:00:00.000Z') => reply({ data: {
    limit: 5, limit_remaining: remaining, effective_budget: remaining === null ? null : { scope: 'key_limit', remaining_usd: remaining, resets_at: resetsAt },
  } });
  const now = new Date('2026-12-30T08:00:00Z');

  it('keeps OpenRouter\'s explanation without its links', async () => {
    expect(providerDetail(videoRefusal)).toBe('This request requires at least $1.00 in balance for video.');
    const error = (await callJson({ ...call, fetcher: reply({ error: { code: 402, message: videoRefusal } }, 402) }).catch(e => e)) as OpenRouterError;
    expect(error).toMatchObject({ code: 'http_402', detail: 'This request requires at least $1.00 in balance for video.' });
  });

  it('pauses a 402 until the key resets only when the key lacks the headroom', async () => {
    const video = new OpenRouterError('http_402', 'x', null, null, providerDetail(videoRefusal));
    expect(await creditStop(video, 'k', { video: true, now, fetcher: keyStatus(0.78) })).toBe('2027-01-01T00:10:00.000Z');
    // Enough left: an ordinary failure, retried as usual.
    expect(await creditStop(video, 'k', { video: true, now, fetcher: keyStatus(3.2) })).toBeNull();
    const text = new OpenRouterError('http_402', 'x', null, null, 'Insufficient credits');
    expect(await creditStop(text, 'k', { video: false, now, fetcher: keyStatus(0.78) })).toBeNull();
    expect(await creditStop(text, 'k', { video: false, now, fetcher: keyStatus(0.01, '2026-12-31T00:00:00.000Z') })).toBe('2026-12-31T00:10:00.000Z');
    // A key without a limit is never near it; an unreadable key pauses until next month, as before.
    expect(await creditStop(text, 'k', { video: false, now, fetcher: keyStatus(null) })).toBeNull();
    expect(await creditStop(text, 'k', { video: false, now, fetcher: reply({}, 401) })).toBe('2027-01-01T00:10:00.000Z');
    expect(await creditStop(new OpenRouterError('http_429', 'x'), 'k', { video: true, now, fetcher: keyStatus(0) })).toBeNull();
  });

  it('estimates conservatively', () => {
    expect(estimateCallUsd(3_000_000, 0, 2, 10)).toBeCloseTo(2);
    expect(estimateCallUsd(0, 1_000_000, 2, 10)).toBeCloseTo(10);
  });
});

describe('apify input and helpers', () => {
  it('requests exactly the given videos with captions', () => {
    const input = youtubeTranscriptInput(['aaaaaaaaaaa', 'bbbbbbbbbbb']);
    expect(input.startUrls).toEqual([{ url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa' }, { url: 'https://www.youtube.com/watch?v=bbbbbbbbbbb' }]);
    expect(input).toMatchObject({ maxResults: 2, maxResultsShorts: 0, transcriptionAndSubtitle: 'ALWAYS_SUBTITLES', subtitlesFormat: 'srt' });
  });

  it('falls back to the actor default build when the pinned build is gone', async () => {
    const urls: string[] = [];
    const run = { data: { id: 'run12345', status: 'READY', defaultDatasetId: 'data1234' } };
    const fetcher = (async (url: string) => {
      urls.push(url);
      return urls.length === 1
        ? new Response(JSON.stringify({ error: { type: 'build-not-found', message: 'Build with number "0.0.340" was not found.' } }), { status: 403 })
        : new Response(JSON.stringify(run), { status: 201 });
    }) as unknown as typeof fetch;
    const started = await startRun({ token: 't', actorId: 'h7sDV53CddomktSi5', build: '0.0.340', input: {}, maxItems: 1, maxTotalChargeUsd: 0.01, fetcher });
    expect(started.id).toBe('run12345');
    expect(new URL(urls[0]!).searchParams.get('build')).toBe('0.0.340');
    expect(new URL(urls[1]!).searchParams.has('build')).toBe(false);
  });

  it('does not retry other start failures', async () => {
    let calls = 0;
    const fetcher = (async () => { calls++; return new Response('{"error":{"type":"not-enough-usage-to-run-paid-actor"}}', { status: 403 }); }) as unknown as typeof fetch;
    await expect(startRun({ token: 't', actorId: 'h7sDV53CddomktSi5', build: 'latest', input: {}, maxItems: 1, maxTotalChargeUsd: 0.01, fetcher })).rejects.toThrow(/HTTP 403/);
    expect(calls).toBe(1);
  });

  it('runs tasks with bounded concurrency in order', async () => {
    let active = 0, peak = 0;
    const result = await mapLimit([1, 2, 3, 4, 5], 2, async n => { active++; peak = Math.max(peak, active); await new Promise(r => setTimeout(r, 5)); active--; return n * 2; });
    expect(result).toEqual([2, 4, 6, 8, 10]);
    expect(peak).toBe(2);
    expect([1, 2, 3, 9].map(backoffMs)).toEqual([3_600_000, 21_600_000, 86_400_000, 86_400_000]);
  });
});

describe('small helpers', () => {
  it('finds the next monthly budget renewal in UTC', async () => {
    const { nextMonthStartIso } = await import('./log');
    expect(nextMonthStartIso(new Date('2026-12-05T01:00:00Z'))).toBe('2027-01-01T00:10:00.000Z');
    expect(nextMonthStartIso(new Date('2026-01-31T23:59:00Z'))).toBe('2026-02-01T00:10:00.000Z');
  });

  it('refuses an unfiltered delete', () => {
    const db = new Db('https://zlfdqzabsfndifxiqguo.supabase.co', 'k');
    expect(() => db.delete('pipeline_keywords', '')).toThrow();
  });
});
