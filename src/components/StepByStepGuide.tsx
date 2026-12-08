import { useEffect, useState } from 'react';
import { ArrowUpRight, ListOrdered } from 'lucide-react';
import { useRecapAuth } from '../lib/auth';
import type { PipelineGuideStep } from '../lib/pipeline-reader-types';
import type { SourceUpdate } from '../lib/types';
import { formatTimestamp, getVideoTimestampUrl } from '../lib/video';
import { useReaderLanguage } from './ReaderLanguage';

function GuideSteps({ videoId, url }: { videoId: string; url: string }) {
  const { t } = useReaderLanguage();
  const { getToken } = useRecapAuth();
  const [steps, setSteps] = useState<PipelineGuideStep[]>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    void (async () => {
      const token = await getToken();
      if (abort.signal.aborted) return;
      if (!token) throw new Error('Guide unavailable');
      const response = await fetch('/api/reader-videos?guide=' + encodeURIComponent(videoId), {
        headers: { authorization: 'Bearer ' + token }, cache: 'no-store', signal: abort.signal,
      });
      if (!response.ok) throw new Error('Guide unavailable');
      const result = await response.json() as { steps: PipelineGuideStep[] };
      if (!abort.signal.aborted) setSteps(result.steps);
    })().catch(() => { if (!abort.signal.aborted) setFailed(true); });
    return () => abort.abort();
  }, [getToken, videoId]);

  if (!steps) return <p role="status">{t(failed ? 'guideUnavailable' : 'loadingShort')}</p>;
  return <ol>
    {steps.map((step, index) => {
      const time = step.startSeconds;
      const link = time === null ? undefined : getVideoTimestampUrl(url, time);
      return <li key={index} title={step.quote}>
        {step.text}{' '}
        {link && time !== null && <a href={link} target="_blank" rel="noopener noreferrer" aria-label={t('watchAt', { text: step.text, time: formatTimestamp(time) })}>{formatTimestamp(time)}</a>}
      </li>;
    })}
  </ol>;
}

export function StepByStepGuide({ update }: { update: SourceUpdate }) {
  const { t } = useReaderLanguage();
  const [open, setOpen] = useState(false);
  const guide = update.pipeline?.guide;
  if (!guide) return null;
  return <details className="step-by-step-guide" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="transcript-button"><ListOrdered size={15} aria-hidden="true" />{t('stepByStepGuide')}</summary>
    {guide.status === 'incomplete' ? <p>{t('guideIncomplete')}</p> : open && <GuideSteps key={guide.videoId} videoId={guide.videoId} url={update.url} />}
    <a className="video-original-link" href={update.url} target="_blank" rel="noopener noreferrer">{t('original')}<ArrowUpRight size={14} aria-hidden="true" /></a>
  </details>;
}
