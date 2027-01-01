import { describe, expect, it, vi } from 'vitest';
import { extractMedia, mediaInput, mediaSegments, videoTimes } from '../../../shared/instagram-extraction';
import type { InstagramAsset } from '../../../shared/instagram-media';
import { groupInstagramMedia, pauseUntil } from '../src/instagram';
import { postEvidenceRule } from '../../../shared/post-prompts';

const video = { type: 'video', url: 'https://video.cdninstagram.com/example.mp4', durationSeconds: 30 } as const;
const image = { type: 'image', url: 'https://photo.cdninstagram.com/example.jpg' } as const;

describe('Instagram media evidence', () => {
  it('sends an MP4 and an image as actual ordered media, without following redirects', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('mp4', { headers: { 'content-type': 'video/mp4' } }))
      .mockResolvedValueOnce(new Response('jpg', { headers: { 'content-type': 'image/jpeg' } }));
    await expect(mediaInput([video, image], fetcher)).resolves.toEqual([
      { type: 'text', text: 'Attachment 1 (video)' }, { type: 'video_url', video_url: { url: 'data:video/mp4;base64,bXA0' } },
      { type: 'text', text: 'Attachment 2 (image)' }, { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,anBn' } },
    ]);
    expect(fetcher).toHaveBeenNthCalledWith(1, video.url, expect.objectContaining({ redirect: 'manual' }));
    await expect(mediaInput([{ ...video, url: 'https://cdninstagram.com.example.org/video.mp4' }], fetcher)).rejects.toThrow('Unrecognized');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('rejects a CDN redirect and groups slides without changing their order', async () => {
    const redirect = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 302, headers: { location: 'https://other.example/file' } }));
    await expect(mediaInput([video], redirect)).rejects.toThrow('HTTP 302');
    expect(redirect).toHaveBeenCalledTimes(1);
    expect(groupInstagramMedia([image, image, image, image, image, video, image])).toEqual([
      [image, image, image, image], [image], [video], [image],
    ]);
    expect(mediaSegments({ items: [{ index: 1, inspected: true, evidence: [{ kind: 'visual', seconds: 0, text: 'A power cable.' }] }] }, [image], 12, 15)[0]?.text)
      .toBe('Slide 13, Visual observation: A power cable.');
  });

  it('extracts all clips of a large reel and offsets the evidence to the original timeline', async () => {
    const asset = { ...video, durationSeconds: 70.16 };
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async url => {
      if (url === asset.url) return new Response('mp4', { headers: { 'content-type': 'video/mp4', 'content-length': '16565289' } });
      const id = `generated_${fetcher.mock.calls.filter(([url]) => url !== asset.url).length}`;
      return Response.json({ id, usage: { cost: 0.0007 }, choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({
        items: [{ index: 1, inspected: true, evidence: [{ kind: 'speech', seconds: 4, text: id }] }],
      }) } }] });
    });
    const output = vi.fn((_options: MediaTransformationOutputOptions) => ({ response: async () => new Response('small mp4', { headers: { 'content-type': 'video/mp4' } }) }));
    const binding = { input: () => ({ transform: () => ({ output }) }) } as unknown as MediaBinding;
    await expect(extractMedia('key', [asset], 2, 4, binding, fetcher)).resolves.toMatchObject({
      ok: true,
      segments: [{ i: 1, start: 4, text: 'Slide 3, Spoken: generated_1' }, { i: 2, start: 49, text: 'Slide 3, Spoken: generated_2' }],
      charges: [{ ref: 'generated_1', cost: 0.0007 }, { ref: 'generated_2', cost: 0.0007 }],
    });
    expect(output.mock.calls).toEqual([[{ mode: 'video', time: '0s', duration: '45s', audio: true }],
      [{ mode: 'video', time: '45s', duration: '26s', audio: true }]]);
  });

  it('pauses a reel refused for credit only while the key lacks the $1.00 video headroom', async () => {
    const refusal = 'This request requires at least $1.00 in balance for video. To increase, visit https://openrouter.ai/workspaces/default/keys/abc';
    // The key resets in two days; the pause ends ten minutes after the reset.
    const resetsAt = Math.floor(Date.now() / 60_000) * 60_000 + 2 * 86_400_000;
    const run = (remaining: number) => extractMedia('key', [video], 0, 1, undefined, vi.fn<typeof fetch>().mockImplementation(async url => {
      if (url === video.url) return new Response('mp4', { headers: { 'content-type': 'video/mp4' } });
      if (String(url).endsWith('/api/v1/key')) return Response.json({ data: { effective_budget: { remaining_usd: remaining, resets_at: new Date(resetsAt).toISOString() } } });
      return Response.json({ error: { code: 402, message: refusal } }, { status: 402 });
    }));
    await expect(run(0.78)).resolves.toMatchObject({
      ok: false, reason: 'Media extraction http_402: This request requires at least $1.00 in balance for video.',
      budgetStop: true, pausedUntil: new Date(resetsAt + 600_000).toISOString(),
    });
    const retried = await run(4.5);
    expect(retried).toMatchObject({ ok: false, budgetStop: false });
    expect(retried).not.toHaveProperty('pausedUntil');
    const now = new Date('2026-12-30T08:00:00Z');
    expect(pauseUntil('2027-01-01T00:10:00.000Z', now)).toBe('2027-01-01T00:10:00.000Z');
    expect(pauseUntil(undefined, now)).toBe('2027-01-01T00:10:00.000Z');
    expect(pauseUntil('2026-12-29T00:00:00.000Z', now)).toBe('2027-01-01T00:10:00.000Z');
  });

  it('distinguishes spoken words, on-screen text and observations and requires every slide', () => {
    const assets: InstagramAsset[] = [video, image];
    const result = { items: [
      { index: 2, inspected: true, evidence: [{ kind: 'visual', seconds: 0, text: 'A power cable sits beside the desktop.' }] },
      { index: 1, inspected: true, evidence: [{ kind: 'speech', seconds: 12, text: 'Use the lower switch.' }, { kind: 'on_screen_text', seconds: 13, text: 'MAIN POWER' }] },
    ] };
    expect(mediaSegments(result, assets)).toEqual([
      { i: 1, start: 12, text: 'Slide 1, Spoken: Use the lower switch.' },
      { i: 2, start: 13, text: 'Slide 1, On-screen text: MAIN POWER' },
      { i: 3, start: 0, text: 'Slide 2, Visual observation: A power cable sits beside the desktop.' },
    ]);
    expect(() => mediaSegments({ items: result.items.slice(1) }, assets)).toThrow('every attachment');
    expect(() => mediaSegments({ items: [{ ...result.items[0], inspected: false }, result.items[1]] }, assets)).toThrow('incomplete');
    expect(postEvidenceRule('instagram:Abc').toLowerCase()).toContain('caption in the title as context only');
    expect(postEvidenceRule('abcdefghijk')).toBe('');
  });

  it('reads minutes.seconds timestamps back as seconds and keeps stray times inside the clip', () => {
    // Seconds for the first minute, then "1", "1.07" (seen live on a 92-second reel).
    expect(videoTimes([0.2, 33.9, 55, 1, 1.07, 1.3], 92.1)).toEqual([0.2, 33.9, 55, 60, 67, 90]);
    // The whole clip written as minutes.seconds (a 71-second reel whose times ran 0.01 to 1.07).
    expect(videoTimes([0, 0.01, 0.27, 0.59, 1.03, 1.07], 71.2)).toEqual([0, 1, 27, 59, 63, 67]);
    // Ordinary seconds stay as they are, even when most speech is early.
    expect(videoTimes([0, 0.5, 2, 3.4], 36.3)).toEqual([0, 0.5, 2, 3.4]);
    expect(videoTimes([0, 4, 12.5, 26], 26.5)).toEqual([0, 4, 12.5, 26]);
    // A time past the end or missing keeps the previous row's time instead of failing the post.
    expect(videoTimes([10, 102, 'x', 61], 62.27)).toEqual([10, 10, 10, 61]);
  });

  it('keeps the usable evidence rows instead of discarding the whole post for one bad row', () => {
    const reel = { ...video, durationSeconds: 62.27 };
    const result = { items: [{ index: 1, inspected: true, evidence: [
      { kind: 'speech', seconds: 2, text: 'What does GPU stand for?' },
      { kind: 'speech', seconds: 102, text: 'Graphics processing unit.' },
      { kind: 'speech', seconds: 20, text: '   ' },
      { kind: 'music', seconds: 21, text: 'Upbeat track' },
      { kind: 'on_screen_text', seconds: 30, text: 'caption '.repeat(100) },
    ] }] };
    const segments = mediaSegments(result, [reel]);
    expect(segments.map(s => [s.start, s.text.slice(0, 30)])).toEqual([
      [2, 'Spoken: What does GPU stand fo'], [2, 'Spoken: Graphics processing un'], [30, 'On-screen text: caption captio'],
    ]);
    expect(segments[2]!.text).toMatch(/caption…$/);
    expect(segments[2]!.text.length).toBeLessThanOrEqual('On-screen text: '.length + 701);
    // Speech claimed for a photo is dropped; nothing usable left still fails.
    expect(() => mediaSegments({ items: [{ index: 1, inspected: true, evidence: [{ kind: 'speech', seconds: 0, text: 'Hi' }] }] }, [image]))
      .toThrow('invalid evidence');
  });
});
