import { describe, expect, it, vi } from 'vitest';
import { extractMedia, mediaInput, mediaSegments } from '../../../shared/instagram-extraction';
import type { InstagramAsset } from '../../../shared/instagram-media';
import { groupInstagramMedia } from '../src/instagram';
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
});
