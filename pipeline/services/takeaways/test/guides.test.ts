import { describe, expect, it, vi } from 'vitest';
import type { JobContext } from '../../../shared/analysis';
import { OpenRouterError } from '../../../shared/openrouter';
import { extractGuide } from '../src/guides';

const instructions = [
  'Unplug the lamp.',
  'Unscrew the collar.',
  'Set the collar aside.',
  'Lift off the shade.',
  'Put the new shade in place.',
  'Tighten the collar by hand.',
  'Plug the lamp back in.',
  'Switch it on and check that the shade sits level.',
];
const source = {
  video_id: 'aaaaaaaaaaa', version: 'g1:source', title: 'Replace a lamp shade', caption: null,
  segments: instructions.map((text, i) => ({ i: i + 1, start: i * 5, text })),
};
const draft = { status: 'steps', steps: instructions.map((text, i) => ({ text, from: i + 1, to: i + 1 })) };

function context(answers: (request: Parameters<JobContext['call']>[0]) => unknown) {
  const call = vi.fn(async request => ({ value: answers(request), ...{ generationId: 'test', costUsd: 0 } }));
  const job = { call: call as unknown as JobContext['call'], ensureBudget: vi.fn(async () => {}), now: new Date(),
    service: { name: 'guides', enabled: true, settings: {}, monthly_budget_usd: 0.75 } } satisfies JobContext;
  return { job, call };
}

describe('step-by-step guide coverage', () => {
  it('keeps all eight ordered steps and quotes, and checks them with a different model', async () => {
    const { job, call } = context(request => request.schemaName === 'guide_steps' ? draft : { status: 'complete', notes: '' });
    const result = await extractGuide(source, job);
    expect(result.status).toBe('complete');
    expect(result.steps.map(step => step.text)).toEqual(instructions);
    expect(result.steps.at(-1)).toMatchObject({ quote: instructions.at(-1), startSeconds: 35 });
    expect(call.mock.calls[0]![0].model).not.toBe(call.mock.calls[1]![0].model);
  });

  it('checks a late section even when extraction found no steps there', async () => {
    const segments = source.segments.flatMap((segment, i) => [{ ...segment, i: i * 2 + 1 }, { i: i * 2 + 2, start: segment.start, text: 'Context. '.repeat(500) }]);
    const { job, call } = context(request => {
      const firstPart = String(request.user).includes('Assigned segments: 1–');
      if (request.schemaName === 'guide_steps') return firstPart
        ? { status: 'steps', steps: [draft.steps[0]] } : { status: 'none', steps: [] };
      return { status: firstPart ? 'complete' : 'incomplete', notes: '' };
    });
    await expect(extractGuide({ ...source, segments }, job)).resolves.toEqual({ status: 'incomplete', steps: [] });
    expect(call.mock.calls.some(([request]) => request.schemaName === 'guide_coverage'
      && request.user.includes(instructions.at(-1)) && request.user.endsWith('[]'))).toBe(true);
  });

  it('repairs a step the draft missed and independently checks the revised list', async () => {
    let checks = 0;
    const { job, call } = context(request => {
      if (request.schemaName === 'guide_coverage') return ++checks === 1
        ? { status: 'revise', notes: 'The final check in segment 8 is missing.' } : { status: 'complete', notes: '' };
      return String(request.user).includes('Coverage feedback') ? draft : { ...draft, steps: draft.steps.slice(0, -1) };
    });
    const result = await extractGuide(source, job);
    expect(result.steps.map(step => step.text)).toEqual(instructions);
    expect(call.mock.calls.map(([request]) => request.schemaName))
      .toEqual(['guide_steps', 'guide_coverage', 'guide_steps', 'guide_coverage']);
  });

  it('retries a truncated coverage response once with room for the whole check', async () => {
    let checks = 0;
    const { job, call } = context(request => {
      if (request.schemaName === 'guide_steps') return draft;
      if (++checks === 1) throw new OpenRouterError('length', 'The answer hit the output limit');
      return { status: 'complete', notes: '' };
    });
    const result = await extractGuide(source, job);
    expect(result.steps.map(step => step.text)).toEqual(instructions);
    const requests = call.mock.calls.map(([request]) => request);
    expect(requests[2]).toMatchObject({ schemaName: 'guide_coverage', user: requests[1]!.user });
    expect(requests[2]!.maxTokens).toBeGreaterThan(requests[1]!.maxTokens);
    expect(job.ensureBudget).toHaveBeenCalledTimes(3);
  });

  it('checks Instagram caption instructions alongside media without inventing timestamps', async () => {
    const caption = 'Before loosening the collar, unplug the lamp.';
    const { job, call } = context(request => request.schemaName === 'guide_steps'
      ? { status: 'steps', steps: [{ text: 'Unplug the lamp.', from: 2, to: 2 }] } : { status: 'complete', notes: '' });
    const result = await extractGuide({ ...source, video_id: 'instagram:sample', caption,
      segments: [{ i: 1, start: 5, text: 'Visual observation: the shade is lifted.' }] }, job);
    expect(result.steps[0]).toMatchObject({ quote: 'Authored caption: ' + caption, startSeconds: null });
    expect(call.mock.calls[1]![0].user).toContain(caption);
  });

  it('keeps ordinary content off the guide path and refuses broken citations', async () => {
    const ordinary = context(() => ({ status: 'none', steps: [] }));
    await expect(extractGuide(source, ordinary.job)).resolves.toEqual({ status: 'none', steps: [] });
    expect(ordinary.call).toHaveBeenCalledTimes(1);
    const broken = context(() => ({ status: 'steps', steps: [draft.steps[0], { text: 'Check the lamp', from: 8, to: 9 }] }));
    await expect(extractGuide(source, broken.job)).rejects.toThrow('Invalid guide citation');
  });
});
