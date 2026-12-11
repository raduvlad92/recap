import type { MonthlyProviderBudget } from '../lib/monthly-provider-budget';
import { RetrievalAttempts } from './RetrievalAttempts';
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Activity, ArrowLeft, ArrowUpRight, Check, ChevronLeft, ChevronRight, ClipboardList, Coins, Layers, LayoutDashboard, Library, LockKeyhole, RefreshCw, Search, ShieldCheck, Sparkles, Tags, Users } from 'lucide-react';
import { AuthButton } from '../components/AuthButton';
import { useRecapAuth } from '../lib/auth';
import type { AdminAudit, AdminOverview, AdminUser, CatalogueCreator, CollectionActivityReport, CollectionJobRecord, ProviderPlan } from '../lib/admin-types';
import type { KeywordReviewRecord } from '../lib/keyword-review-types';
import { KeywordReviews, type KeywordReviewRequest } from './KeywordReviews';
import { AnalysisReviews, type ApplyVideoReviews, type DecideContentReview, type LoadContentReview } from './AnalysisReviews';
import { PipelineReviewExpiryNote, PipelineReviews, PipelineSkippedList } from './PipelineReviews';
import type { PipelineReview, PipelineReviewDecision, PipelineReviewExpiry, PipelineReviewIdentity, PipelineSkippedItem } from '../lib/pipeline-review-types';
import type { ContentReviewDetail, ContentReviewSummary, VideoReviewResult } from '../lib/content-review-types';
import { CollectionCosts, CostFilterForm } from './CollectionCosts';
import { AnalysisSettings, type SaveAnalysisModelRequest, type CheckAnalysisConnectionRequest } from './AnalysisSettings';
import type { AnalysisConnectionStatus, AnalysisModelSelection, AnalysisSettings as AnalysisSettingsData } from '../lib/analysis-settings-types';
import './admin.css';

type Section = 'overview' | 'users' | 'user' | 'creators' | 'plans' | 'jobs' | 'costs' | 'audit' | 'keywords' | 'reviews' | 'analysis' | 'pipeline-reviews';
interface Route { section: Section; page: number; q: string; id: string; status: string; provider: string; user: string; from: string; to: string; source: string; showOlderReviews?: boolean }
interface Payload {
  overview?: AdminOverview; development?: boolean; users?: AdminUser[]; creators?: CatalogueCreator[];
  plans?: ProviderPlan[]; jobs?: CollectionJobRecord[]; events?: AdminAudit[]; keywords?: KeywordReviewRecord[]; reviews?: ContentReviewSummary[]; review?: ContentReviewDetail; published?: boolean; decisions?: VideoReviewResult[]; groupTotal?: number; total?: number; page?: number; pageSize?: number;
  health?: { apifyEnabled: boolean; feedEnabled: boolean; automaticScheduling: boolean };
  costs?: CollectionActivityReport;
  monthlyProviderBudget?: MonthlyProviderBudget | null;
  analysis?: AnalysisSettingsData; selection?: AnalysisModelSelection;
  connection?: AnalysisConnectionStatus;
  pipelineReviews?: PipelineReview[];
  pipelineDecision?: PipelineReviewIdentity & { decision: PipelineReviewDecision };
  pipelineExpiry?: PipelineReviewExpiry | null;
  pipelineSkipped?: PipelineSkippedItem[] | null;
  record?: CatalogueCreator | ProviderPlan | KeywordReviewRecord | ContentReviewSummary;
}
interface ApiProblem { status: number; message: string }
type RequestAdmin = (params: URLSearchParams, body?: Record<string, unknown>) => Promise<Payload>;
const sections = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard }, { id: 'users', label: 'Readers', icon: Users },
  { id: 'creators', label: 'Creators', icon: Library }, { id: 'plans', label: 'Collection plans', icon: Layers },
  { id: 'reviews', label: 'Review queue', icon: Tags },
  { id: 'pipeline-reviews', label: 'Pipeline v2 review', icon: ClipboardList },
  { id: 'analysis', label: 'Analysis model', icon: Sparkles },
  { id: 'costs', label: 'Collection costs', icon: Coins },
  { id: 'jobs', label: 'Collection jobs', icon: Activity }, { id: 'audit', label: 'Access log', icon: ClipboardList },
] as const;
const emptyRoute: Route = { section: 'overview', page: 0, q: '', id: '', status: '', provider: '', user: '', from: '', to: '', source: '' };
function readRoute(): Route {
  const p = new URLSearchParams(window.location.search), section = p.get('section') || 'overview';
  return { section: ['overview', 'users', 'user', 'creators', 'plans', 'jobs', 'costs', 'audit', 'keywords', 'reviews', 'analysis', 'pipeline-reviews'].includes(section) ? section as Section : 'overview', page: Math.min(10000, Math.max(0, Number.parseInt(p.get('page') || '0') || 0)), q: (p.get('q') || '').slice(0, 120), id: p.get('id') || '', status: section === 'keywords' || section === 'reviews' ? keywordStatus(p.get('status') || '') : p.get('status') || '', provider: p.get('provider') || '', user: p.get('user') || '', from: p.get('from') || '', to: p.get('to') || '', source: p.get('source') || '', showOlderReviews: section === 'reviews' && p.get('older') === '1' };
}
const keywordStatus = (status: string): KeywordReviewRecord['status'] => status === 'approved' || status === 'rejected' ? status : 'pending';
function routeParams(route: Route) {
  const params = new URLSearchParams({ section: route.section });
  if (route.page) params.set('page', String(route.page));
  for (const key of ['q', 'id', 'status', 'provider', 'user', 'from', 'to', 'source'] as const) if (route[key]) params.set(key, route[key]);
  if (route.section === 'keywords' || route.section === 'reviews') params.set('status', keywordStatus(route.status));
  if (route.section === 'reviews' && keywordStatus(route.status) === 'pending' && route.showOlderReviews) params.set('older', '1');
  return params;
}
const count = (n: number) => n.toLocaleString();
const money = (n: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(n);
const providerName = (provider: string) => ({ apify: 'Apify', brightdata: 'Bright Data', native_feed: 'Public feed', feed: 'Public feed', undecided: 'To be decided' }[provider] || provider);
function DateText({ value, empty = 'Not recorded' }: { value: string | number | null; empty?: string }) {
  if (!value) return <span className="ra-muted">{empty}</span>;
  const date = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(Number(value.slice(0, 4)), Number(value.slice(5, 7)) - 1, Number(value.slice(8, 10))) : new Date(value);
  if (!Number.isFinite(date.getTime())) return <span className="ra-muted">Not recorded</span>;
  return <time dateTime={date.toISOString()} title={date.toLocaleString()}>{date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}</time>;
}
function External({ url, children }: { url: string; children: ReactNode }) {
  try { const parsed = new URL(url); if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return <span>{children}</span>; }
  catch { return <span>{children}</span>; }
  return <a className="ra-external" href={url} target="_blank" rel="noopener noreferrer">{children}<ArrowUpRight size={13} aria-hidden="true" /></a>;
}
function Badge({ children, tone = '' }: { children: ReactNode; tone?: 'green' | 'amber' | 'red' | '' }) { return <span className={`ra-badge ${tone ? `ra-badge-${tone}` : ''}`}>{children}</span>; }
function PanelMessage({ title, children, action, error = false }: { title: string; children?: ReactNode; action?: ReactNode; error?: boolean }) {
  return <div className={`ra-message ${error ? 'ra-message-error' : ''}`} role={error ? 'alert' : undefined}><h2>{title}</h2>{children && <div className="ra-prose">{children}</div>}{action && <div className="ra-message-actions">{action}</div>}</div>;
}
function Paginator({ route, total, pageSize = 50, go }: { route: Route; total: number; pageSize?: number; go: (route: Route) => void }) {
  const start = total ? route.page * pageSize + 1 : 0, end = Math.min((route.page + 1) * pageSize, total);
  return <div className="ra-pagination"><p>{count(start)}–{count(end)} of {count(total)}</p><div><button className="ra-button ra-button-small" disabled={route.page === 0} onClick={() => go({ ...route, page: route.page - 1 })}><ChevronLeft size={15} aria-hidden="true" />Previous</button><button className="ra-button ra-button-small" disabled={end >= total} onClick={() => go({ ...route, page: route.page + 1 })}>Next<ChevronRight size={15} aria-hidden="true" /></button></div></div>;
}
function SearchForm({ label, value, submit }: { label: string; value: string; submit: (q: string) => void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return <form className="ra-search" role="search" onSubmit={event => { event.preventDefault(); submit(draft.trim()); }}><Search size={17} aria-hidden="true" /><label className="sr-only" htmlFor="ra-search-input">{label}</label><input id="ra-search-input" type="search" maxLength={120} placeholder={label} value={draft} onChange={event => setDraft(event.target.value)} /><button type="submit">Search</button>{value && <button type="button" onClick={() => { setDraft(''); submit(''); }}>Clear</button>}</form>;
}
function TableRegion({ label, children }: { label: string; children: ReactNode }) { return <div className="ra-table-region" role="region" aria-label={label} tabIndex={0}>{children}</div>; }
function Metric({ label, value, children }: { label: string; value: ReactNode; children?: ReactNode }) { return <div className="ra-metric"><dt>{label}</dt><dd>{value}</dd>{children && <p>{children}</p>}</div>; }

function usePrivateRequest(userId: string): RequestAdmin {
  const auth = useRecapAuth(), current = useRef({ userId: auth.userId, signedIn: auth.isSignedIn });
  current.current = { userId: auth.userId, signedIn: auth.isSignedIn };
  const active = useRef(true), controllers = useRef(new Set<AbortController>());
  useEffect(() => { active.current = true; return () => { active.current = false; for (const controller of controllers.current) controller.abort(); controllers.current.clear(); }; }, [userId]);
  return useCallback(async (params, body) => {
    const controller = new AbortController(); controllers.current.add(controller);
    const validAccount = () => active.current && current.current.signedIn && current.current.userId === userId && !controller.signal.aborted;
    try {
      const token = await auth.getToken();
      if (!validAccount()) throw new DOMException('Account changed', 'AbortError');
      if (!token) throw { status: 401, message: 'Your session could not be verified. Sign out and back in, then retry.' } satisfies ApiProblem;
      const response = await fetch('/api/admin?' + params, { method: body ? ['save_analysis_model', 'check_analysis_connection'].includes(String(body.action)) ? 'POST' : 'PATCH' : 'GET', headers: { authorization: 'Bearer ' + token, ...(body ? { 'content-type': 'application/json' } : {}) }, cache: 'no-store', credentials: 'omit', signal: controller.signal, ...(body ? { body: JSON.stringify(body) } : {}) });
      const result = await response.json().catch(() => null) as (Payload & { error?: { message?: string } }) | null;
      if (!validAccount()) throw new DOMException('Account changed', 'AbortError');
      if (!response.ok) throw { status: response.status, message: result?.error?.message || 'The admin service could not be reached. Retry in a moment.' } satisfies ApiProblem;
      if (!result) throw { status: 502, message: 'The admin service returned an unreadable response. Retry in a moment.' } satisfies ApiProblem;
      return result;
    } finally { controllers.current.delete(controller); }
  }, [auth.getToken, userId]);
}
const asProblem = (error: unknown): ApiProblem => error && typeof error === 'object' && 'status' in error && 'message' in error ? error as ApiProblem : { status: 0, message: 'The connection was interrupted. Check your connection and retry.' };
const aborted = (error: unknown) => error instanceof DOMException && error.name === 'AbortError';

export default function AdminApp() {
  const auth = useRecapAuth();
  useEffect(() => { const previous = document.title; document.title = 'Administration | recap'; return () => { document.title = previous; }; }, []);
  if (!auth.isLoaded) return <AdminGate title="Loading your account…"><p>Checking your sign-in before opening administration.</p></AdminGate>;
  if (!auth.isSignedIn || !auth.userId) return <AdminGate title="Your view behind the scenes."><p>Sign in with an account granted administrator access to see readers, followed channels and collection operations.</p>{!auth.isConfigured && <p>Sign-in is not configured in this build.</p>}<div className="ra-message-actions"><AuthButton /><a className="ra-button" href="/">Open recap</a></div></AdminGate>;
  return <PrivateAdmin key={auth.userId} userId={auth.userId} />;
}
function Brand() { return <a className="ra-brand" href="/" aria-label="recap home"><span><Sparkles size={24} aria-hidden="true" /></span>recap<span className="ra-brand-slash">/</span></a>; }
function AdminGate({ title, children }: { title: string; children: ReactNode }) { return <div className="recap-admin"><header className="ra-topbar"><Brand /><span className="ra-topbar-label">Administration</span></header><main className="ra-gate"><LockKeyhole size={30} strokeWidth={1.5} aria-hidden="true" /><h1>{title}</h1><div className="ra-prose">{children}</div></main></div>; }

function PrivateAdmin({ userId }: { userId: string }) {
  const request = usePrivateRequest(userId), [route, setRoute] = useState<Route>(readRoute), [refresh, setRefresh] = useState(0), [keywordBusy, setKeywordBusy] = useState(false), [analysisBusy, setAnalysisBusy] = useState(false), [pipelineReviewBusy, setPipelineReviewBusy] = useState(false), [reviewFeedback, setReviewFeedback] = useState('');
  const [resource, setResource] = useState<{ data: Payload | null; loading: boolean; error: ApiProblem | null; query: string }>({ data: null, loading: true, error: null, query: '' });
  const query = routeParams(route).toString(), titleRef = useRef<HTMLHeadingElement>(null), focusAfterKeywordReload = useRef(false);
  const go = (next: Route) => { setReviewFeedback(''); setRoute(next); window.history.pushState(null, '', '/admin/?' + routeParams(next)); };
  useEffect(() => { const listener = () => setRoute(readRoute()); window.addEventListener('popstate', listener); return () => window.removeEventListener('popstate', listener); }, []);
  useEffect(() => {
    let cancelled = false; setResource({ data: null, loading: true, error: null, query });
    const params = new URLSearchParams(query);
    if (params.get('section') === 'reviews' && params.get('status') === 'pending') {
      params.set('group', 'source');
      params.set('review_scope', params.get('older') === '1' ? 'older' : 'decision');
      params.delete('older');
    }
    void request(params).then(data => { if (!cancelled) setResource({ data, loading: false, error: null, query }); }).catch(error => { if (!cancelled && !aborted(error)) setResource({ data: null, loading: false, error: asProblem(error), query }); });
    return () => { cancelled = true; };
  }, [query, refresh, request]);
  useEffect(() => { titleRef.current?.focus({ preventScroll: true }); }, [route.section, route.id]);
  useEffect(() => {
    if (focusAfterKeywordReload.current && (route.section === 'keywords' || route.section === 'reviews' || route.section === 'pipeline-reviews') && !resource.loading && resource.query === query) {
      focusAfterKeywordReload.current = false;
      titleRef.current?.focus({ preventScroll: true });
    }
  }, [resource.loading, resource.query, query, route.section]);
  const retry = () => setRefresh(value => value + 1), pageTitle = route.section === 'user' ? 'Reader details' : route.section === 'keywords' ? 'Keyword review' : sections.find(section => section.id === route.section)?.label || 'Overview';
  const reloadKeywords = () => { focusAfterKeywordReload.current = true; retry(); };
  const reloadReviews = () => { focusAfterKeywordReload.current = true; if (route.page > 0 && keywordStatus(route.status) !== 'pending') go({ ...route, page: 0 }); else retry(); };
  const decidePipelineReview = async ({ item_type, item_id, checker_version, revision }: PipelineReview, decision: PipelineReviewDecision) => {
    setPipelineReviewBusy(true);
    setReviewFeedback('');
    try {
      const { pipelineDecision } = await request(new URLSearchParams(), { action: 'pipeline_review', item_type, item_id, checker_version, revision, decision });
      if (pipelineDecision?.item_type !== item_type || pipelineDecision.item_id !== item_id ||
          pipelineDecision.checker_version !== checker_version || pipelineDecision.revision !== revision || pipelineDecision.decision !== decision) {
        throw { status: 502, message: 'The decision could not be confirmed. Refresh the queue before trying again.' } satisfies ApiProblem;
      }
      if (routeParams(readRoute()).toString() !== query) return;
      focusAfterKeywordReload.current = true;
      if (route.page > 0) go({ ...route, page: 0 });
      else retry();
      setReviewFeedback(decision === 'approve' ? 'Item approved.' : 'Item rejected.');
    } finally { setPipelineReviewBusy(false); }
  };
  const replaceCreator = (record: CatalogueCreator) => setResource(previous => ({ ...previous, data: previous.data ? { ...previous.data, creators: previous.data.creators?.map(item => item.id === record.id ? { ...item, ...record, catalogue_channels: item.catalogue_channels } : item) } : null }));
  const replacePlan = (record: ProviderPlan) => setResource(previous => ({ ...previous, data: previous.data ? { ...previous.data, plans: previous.data.plans?.map(item => item.platform === record.platform ? record : item) } : null }));
  const reviewKeyword: KeywordReviewRequest = async body => {
    const { record } = await request(new URLSearchParams(), body);
    if (!record || !('content_hash' in record) || record.id !== body.id || record.status !== (body.decision === 'approve' ? 'approved' : 'rejected')) throw { status: 502, message: 'The server did not confirm this keyword decision. Reload the latest reviews before trying again.' } satisfies ApiProblem;
    return record;
  };
  const loadReview: LoadContentReview = useCallback(async (item, promptPage = 0) => {
    const { review } = await request(new URLSearchParams({ section: 'review', id: item.id, origin: item.origin, promptPage: String(promptPage) }));
    if (!review || review.id !== item.id || review.origin !== item.origin) throw { status: 502, message: 'The source and prompt could not be confirmed. Reload the latest reviews.' } satisfies ApiProblem;
    return review;
  }, [request]);
  const decideReview: DecideContentReview = useCallback(async (body, options) => {
    if (options?.silent) setReviewFeedback('');
    const result = await request(new URLSearchParams(), { ...body }), record = result.record;
    if (!record || !('origin' in record) || record.id !== body.id || record.origin !== body.origin || record.status !== (body.decision === 'approve' ? 'approved' : 'rejected') || result.published !== (body.decision === 'approve')) throw { status: 502, message: 'The server did not confirm this decision. Reload before trying again.' } satisfies ApiProblem;
    if (!options?.silent) setReviewFeedback(body.decision === 'approve' ? 'Confirmed and published.' : 'Rejected.');
    return { record, published: result.published };
  }, [request]);
  const applyVideoReviews: ApplyVideoReviews = useCallback(async targets => {
    setReviewFeedback('');
    const result = await request(new URLSearchParams(), { action: 'apply_video_reviews', targets });
    if (!Array.isArray(result.decisions)) throw { status: 502, message: 'Reload to check the saved decisions.' } satisfies ApiProblem;
    return result.decisions;
  }, [request]);
  const saveAnalysis: SaveAnalysisModelRequest = async body => {
    const { selection } = await request(new URLSearchParams({ section: 'analysis' }), { ...body });
    if (!selection) throw { status: 502, message: 'The server did not confirm the model selection. Reload before trying again.' } satisfies ApiProblem;
    return selection;
  };
  const checkAnalysisConnection: CheckAnalysisConnectionRequest = async () => {
    const { connection } = await request(new URLSearchParams({ section: 'analysis' }), { action: 'check_analysis_connection' });
    if (!connection) throw { status: 502, message: 'The server did not return a connection status. Retry the check.' } satisfies ApiProblem;
    return connection;
  };
  return <div className="recap-admin">
    <a className="ra-skip" href="#ra-main">Skip to admin content</a>
    <header className="ra-topbar"><Brand /><span className="ra-topbar-label">Administration</span><div className="ra-header-links"><a href="/">Workspace<ArrowUpRight size={14} aria-hidden="true" /></a><a href="/creators/">Creator directory<ArrowUpRight size={14} aria-hidden="true" /></a><AuthButton /></div></header>
    <div className="ra-layout"><aside className="ra-sidebar"><nav aria-label="Administration">{sections.map(({ id, label, icon: Icon }) => <button key={id} className={route.section === id || (id === 'users' && route.section === 'user') ? 'active' : ''} aria-current={route.section === id || (id === 'users' && route.section === 'user') ? 'page' : undefined} onClick={() => go({ ...emptyRoute, section: id })}><Icon size={18} strokeWidth={1.6} aria-hidden="true" />{label}</button>)}</nav><div className="ra-sidebar-note"><ShieldCheck size={19} aria-hidden="true" /><strong>Private workspace</strong><p>Access is checked on the server. Collection plans stay separate from live runs.</p></div></aside>
    <main id="ra-main" className="ra-main"><div className="ra-page-top"><div><h1 ref={titleRef} tabIndex={-1}>{pageTitle}</h1><p>{({ overview: 'A clear view of the people, sources and operations behind recap.', users: 'Everyone who signed up, including readers without a saved workspace.', user: 'Actual saved follows and recorded activity for this reader.', creators: 'People, studios and their researched public channels.', plans: 'Compare and prepare providers. Editing a plan never starts collection.', keywords: 'Review suggested keywords against their original mention evidence.', reviews: 'Confirm, improve or reject held keywords and recaps.', 'pipeline-reviews': 'Low-confidence takeaways and keywords, held back from readers. Decide them if you like; nothing waits on you.', analysis: 'Choose an approved model for future content analysis.', jobs: 'Recorded requests and provider runs, with observed costs kept separate.', costs: 'Supplier fees by source, reader and UTC day, with every check available to inspect.', audit: 'Administrative access and changes, recorded without copied reader content.' })[route.section]}</p></div><button className="ra-button" onClick={route.section === 'reviews' ? reloadReviews : route.section === 'keywords' ? reloadKeywords : retry} disabled={resource.loading || keywordBusy || analysisBusy || pipelineReviewBusy}><RefreshCw size={15} aria-hidden="true" />Refresh</button></div>
    {resource.loading || resource.query !== query ? <div className="ra-loading" role="status"><RefreshCw size={18} aria-hidden="true" />Loading {pageTitle.toLowerCase()}…</div> : resource.error ? <>{route.section === 'costs' && resource.error.status !== 401 && resource.error.status !== 403 && <CostFilterForm key={query} filters={route} onChange={filters => go({ ...route, ...filters })} />}<PanelMessage error title={resource.error.status === 403 ? 'Administrator access required' : resource.error.status === 503 ? 'Administration needs configuration' : resource.error.status === 401 ? 'Sign-in needs refreshing' : 'This view could not be loaded'} action={<button className="ra-button" onClick={retry}>Retry</button>}><p>{resource.error.message}</p>{resource.error.status === 403 && <p>Use the account granted administrator access. You can switch accounts from the account menu.</p>}{resource.error.status === 503 && <p>No private reader data is shown. Server configuration or access logging needs attention.</p>}</PanelMessage></> : resource.data ? <>
      {route.section === 'overview' && resource.data.overview && <Overview data={resource.data.overview} development={resource.data.development === true} go={go} />}
      {route.section === 'users' && <Readers users={resource.data.users || []} total={resource.data.total || 0} pageSize={resource.data.pageSize} route={route} go={go} />}
      {route.section === 'user' && (resource.data.users?.[0] ? <ReaderDetail user={resource.data.users[0]} go={go} /> : <PanelMessage title="This reader was not found"><p>Refresh the reader list to see current accounts.</p></PanelMessage>)}
      {route.section === 'creators' && <Creators creators={resource.data.creators || []} total={resource.data.total || 0} route={route} pageSize={resource.data.pageSize} go={go} request={request} onSaved={replaceCreator} reload={retry} />}
      {route.section === 'plans' && <Plans plans={resource.data.plans || []} health={resource.data.health} request={request} onSaved={replacePlan} reload={retry} />}
      {route.section === 'analysis' && (resource.data.analysis ? <AnalysisSettings settings={resource.data.analysis} request={saveAnalysis} checkConnection={checkAnalysisConnection} reload={retry} onPendingChange={setAnalysisBusy} /> : <PanelMessage error title="Analysis settings unavailable"><p>Reload to read the latest model selection.</p><button type="button" className="ra-button" onClick={retry}>Reload latest selection</button></PanelMessage>)}
      {route.section === 'reviews' && <>{reviewFeedback && <p className="ra-save-success" role="status">{reviewFeedback}</p>}<AnalysisReviews
        data={resource.data} status={keywordStatus(route.status)} page={route.page} day={route.from}
        showOlder={route.showOlderReviews} onShowOlderChange={showOlderReviews => go({ ...route, showOlderReviews, from: '', page: 0 })}
        onDayChange={from => go({ ...route, from, page: 0 })} onStatusChange={status => { setReviewFeedback(''); focusAfterKeywordReload.current = true; go({ ...emptyRoute, section: 'reviews', status }); }}
        onPageChange={page => { setReviewFeedback(''); focusAfterKeywordReload.current = true; go({ ...route, page }); }} loadDetail={loadReview} decide={decideReview}
        applyVideoReviews={applyVideoReviews} reload={reloadReviews} onPendingChange={setKeywordBusy} /></>}
      {route.section === 'keywords' && <KeywordReviews data={resource.data} status={keywordStatus(route.status)} page={route.page} onStatusChange={status => { focusAfterKeywordReload.current = true; go({ ...emptyRoute, section: 'keywords', status }); }} onPageChange={page => { focusAfterKeywordReload.current = true; go({ ...route, page }); }} request={reviewKeyword} reload={reloadKeywords} onPendingChange={setKeywordBusy} />}
      {route.section === 'pipeline-reviews' && <>
        {reviewFeedback && <p className="ra-save-success" role="status">{reviewFeedback}</p>}
        <PipelineReviewExpiryNote expiry={resource.data.pipelineExpiry} />
        {resource.data.total === 0 ? <p className="ra-review-empty">No borderline items to review.</p> :
          <PipelineReviews reviews={resource.data.pipelineReviews || []} onDecision={decidePipelineReview} />}
        {(route.page > 0 || (resource.data.total ?? 0) > (resource.data.pageSize ?? 20)) &&
          <Paginator route={route} total={resource.data.total ?? 0} pageSize={resource.data.pageSize} go={go} />}
        <PipelineSkippedList items={resource.data.pipelineSkipped} />
      </>}
      {route.section === 'jobs' && <Jobs jobs={resource.data.jobs || []} total={resource.data.total || 0} pageSize={resource.data.pageSize} route={route} go={go} />}
      {route.section === 'costs' && resource.data.costs && <CollectionCosts data={resource.data.costs} budget={resource.data.monthlyProviderBudget} filters={route} onChange={filters => go({ ...route, ...filters })} openReader={id => go({ ...emptyRoute, section: 'user', id })} />}
      {route.section === 'audit' && <Audit events={resource.data.events || []} total={resource.data.total || 0} pageSize={resource.data.pageSize} route={route} go={go} />}
    </> : <PanelMessage title="No data returned"><p>Refresh this view to try again.</p></PanelMessage>}
    <footer className="ra-footer">recap administration<span>Private views are excluded from search indexing.</span></footer></main></div>
  </div>;
}

function Overview({ data, development, go }: { data: AdminOverview; development: boolean; go: (route: Route) => void }) {
  return <>
    <section className="ra-overview-heading"><div><h2>A clear view of recap.</h2><p>Follow the journey from a new reader to the sources they choose.</p></div><Badge tone="green">Live backend data</Badge></section>
    <dl className="ra-metrics"><Metric label="Signed-up readers" value={count(data.signedUp)}>Includes accounts without a saved workspace.</Metric><Metric label="Saved workspaces" value={count(data.workspaces)}>{data.workspaceCountExact ? 'Exact database count.' : 'Available database count.'}</Metric><Metric label="Followed channels" value={count(data.followedChannels)}>Saved source selections across readers; overlapping follows remain counted.</Metric><Metric label="Catalogue channels" value={count(data.catalogueChannels)}>{count(data.catalogueCreators)} people and publishing groups.</Metric></dl>
    <div className="ra-overview-grid"><section className="ra-paper"><div className="ra-section-top"><h2>Collection, in perspective</h2><Badge>{data.apifyEnabled ? 'Apify runtime available' : 'Paid collection off'}</Badge></div><dl className="ra-inline-facts"><div><dt>Actors in collection plans</dt><dd>{count(data.plannedActors)}</dd></div><div><dt>Distinct actors used in recorded runs</dt><dd>{count(data.usedActors)}</dd></div><div><dt>Collection jobs recorded</dt><dd>{count(data.jobs)}</dd></div><div><dt>Running / failed</dt><dd>{count(data.runningJobs)} / {count(data.failedJobs)}</dd></div></dl><p className="ra-note">An actor is a scraper implementation. Following several channels can reuse one actor; a planned actor has not necessarily run.</p><button className="ra-text-button" onClick={() => go({ ...emptyRoute, section: 'jobs' })}>Inspect collection jobs<ArrowUpRight size={14} aria-hidden="true" /></button></section>
    <section className="ra-paper ra-cost-summary"><h2>Observed collection cost</h2><p className="ra-cost-value">{data.jobs ? money(data.observedCostUsd) : '—'}</p><p>{data.jobs ? 'Sum of provisional fees reported for collection jobs.' : 'No collection jobs have been recorded yet.'}</p>{data.unknownCostJobs > 0 ? <p className="ra-warning">{count(data.unknownCostJobs)} {data.unknownCostJobs === 1 ? 'job has' : 'jobs have'} an unreported cost. The observed sum is incomplete.</p> : <p className="ra-note">Builds, hosting, AI, transcription and historical provider bills are not included.</p>}<p className="ra-note">Provider fees can change after a run finishes; reported amounts are not final invoices. Actor builds are recorded separately.</p><p className="ra-note">Tracked from <DateText value={data.telemetrySince} />. Earlier activity is not reconstructed.</p></section></div>
    <section className="ra-paper"><div className="ra-section-top"><h2>Sources on the map</h2><button className="ra-text-button" onClick={() => go({ ...emptyRoute, section: 'creators' })}>Explore catalogue<ArrowUpRight size={14} aria-hidden="true" /></button></div>{Object.keys(data.platformCounts).length ? <dl className="ra-platform-counts">{Object.entries(data.platformCounts).map(([platform, n]) => <div key={platform}><dt>{platform}</dt><dd>{count(n)}</dd><p>Researched channels</p></div>)}</dl> : <p className="ra-note">The researched catalogue has not been imported yet.</p>}<p className="ra-note">Research confirms account associations. It does not mean posts or transcripts have been collected.</p></section>
    <div className="ra-bottom-note"><ShieldCheck size={18} aria-hidden="true" /><p>{data.automaticScheduling ? 'Hourly checks are available for enabled readers.' : 'Automatic collection scheduling is off.'}{development ? ' Sign-in currently uses the Clerk development app.' : ''} Source collection and delivery are not activated by this admin panel.</p></div>
  </>;
}

function Readers({ users, total, pageSize, route, go }: { users: AdminUser[]; total: number; pageSize?: number; route: Route; go: (route: Route) => void }) {
  return <><div className="ra-list-tools"><SearchForm label="Search readers by name or email" value={route.q} submit={q => go({ ...route, q, page: 0 })} /><p>{count(total)} registered {total === 1 ? 'account' : 'accounts'}</p></div>{users.length ? <TableRegion label="Registered readers; scroll for more columns"><table className="ra-table ra-readers-table"><caption className="sr-only">Registered readers and their saved workspace activity</caption><thead><tr><th scope="col">Reader</th><th scope="col">Signed up</th><th scope="col">Last sign-in</th><th scope="col">Workspace</th><th scope="col">Channels</th><th scope="col">Jobs / actors used</th><th scope="col">Observed cost</th><th scope="col"><span className="sr-only">Details</span></th></tr></thead><tbody>{users.map(user => <tr key={user.id}><th scope="row"><button className="ra-person-button" onClick={() => go({ ...emptyRoute, section: 'user', id: user.id })}>{user.name}</button><small>{user.email || 'No primary email'}</small><div className="ra-badges">{user.isTest && <Badge tone="amber">Test account</Badge>}{user.banned && <Badge tone="red">Banned</Badge>}{user.locked && <Badge tone="amber">Locked</Badge>}</div></th><td><DateText value={user.createdAt} /></td><td><DateText value={user.lastSignInAt} empty="Never" /></td><td>{user.hasWorkspace ? <><Badge tone="green">Saved</Badge><small><DateText value={user.workspaceUpdatedAt} /></small></> : <span className="ra-muted">Not created</span>}</td><td>{count(user.follows.length)}</td><td>{count(user.jobCount)} / {count(user.actorsUsed.length)}</td><td>{user.jobCount ? money(user.observedCostUsd) : '—'}{user.unknownCostJobs > 0 && <small>{count(user.unknownCostJobs)} unknown {user.unknownCostJobs === 1 ? 'cost' : 'costs'}</small>}</td><td><button className="ra-button ra-button-small" onClick={() => go({ ...emptyRoute, section: 'user', id: user.id })} aria-label={'View ' + user.name}>View<ArrowUpRight size={14} aria-hidden="true" /></button></td></tr>)}</tbody></table></TableRegion> : <PanelMessage title={route.q ? 'No readers match this search' : 'No signups yet'}><p>{route.q ? 'Try a different name or email address.' : 'New Clerk accounts will appear here, even before they save a workspace.'}</p></PanelMessage>}<Paginator route={route} go={go} total={total} pageSize={pageSize} /></>;
}

function ReaderDetail({ user, go }: { user: AdminUser; go: (route: Route) => void }) {
  return <><button className="ra-text-button ra-back" onClick={() => go({ ...emptyRoute, section: 'users' })}><ArrowLeft size={15} aria-hidden="true" />All readers</button><section className="ra-reader-heading"><div className="ra-avatar">{user.name.slice(0, 2).toUpperCase()}</div><div><h2>{user.name}</h2><p>{user.email || 'No primary email'}</p><div className="ra-badges">{user.isTest && <Badge tone="amber">Synthetic test account</Badge>}{user.banned && <Badge tone="red">Banned</Badge>}{user.locked && <Badge tone="amber">Locked</Badge>}<Badge>{user.hasWorkspace ? 'Saved workspace' : 'No workspace yet'}</Badge></div></div></section><dl className="ra-reader-dates"><div><dt>Signed up</dt><dd><DateText value={user.createdAt} /></dd></div><div><dt>Last sign-in</dt><dd><DateText value={user.lastSignInAt} empty="Never" /></dd></div><div><dt>Workspace updated</dt><dd><DateText value={user.workspaceUpdatedAt} /></dd></div><div><dt>Interface / recap language</dt><dd>{user.interfaceLanguage || 'Not saved'} / {user.recapLanguage || 'Not saved'}</dd></div></dl>
    <dl className="ra-metrics ra-reader-metrics"><Metric label="Followed channels" value={count(user.follows.length)}>Actual saved source selections.</Metric><Metric label="Saved updates" value={count(user.savedCount)}>{count(user.readLaterCount)} marked Read later.</Metric><Metric label="Imported updates" value={count(user.importedCount)}>Currently stored in this workspace.</Metric><Metric label="Recorded collection jobs" value={count(user.jobCount)}>{count(user.actorsUsed.length)} distinct Apify actors used.</Metric></dl>
    <section className="ra-paper"><div className="ra-section-top"><h2>Creators and channels followed</h2><span className="ra-muted">Actual saved selections</span></div>{user.follows.length ? <TableRegion label="This reader's followed channels"><table className="ra-table"><thead><tr><th scope="col">Channel / source</th><th scope="col">Creator</th><th scope="col">Platform</th><th scope="col">Coverage state</th></tr></thead><tbody>{user.follows.map(follow => <tr key={follow.id}><th scope="row">{follow.url ? <External url={follow.url}>{follow.name}</External> : follow.name}<small className="ra-long-url">{follow.url || 'Source URL unavailable'}</small></th><td>{follow.creatorNames.length ? follow.creatorNames.join(', ') : <span className="ra-muted">Identity not linked</span>}</td><td>{follow.platform}</td><td>{follow.status}</td></tr>)}</tbody></table></TableRegion> : <p className="ra-note">{user.hasWorkspace ? 'This reader has no saved channel follows.' : 'This account has not saved a workspace or selected sources yet.'}</p>}</section>
    <section className="ra-paper"><div className="ra-section-top"><h2>Provider usage</h2><button className="ra-button ra-button-small" disabled={!user.ownerId} onClick={() => { if (user.ownerId) go({ ...emptyRoute, section: 'costs', user: user.ownerId }); }}>View costs and check logs<ArrowUpRight size={14} aria-hidden="true" /></button></div><dl className="ra-inline-facts"><div><dt>Distinct Apify actors used</dt><dd>{count(user.actorsUsed.length)}</dd></div><div><dt>Observed collection cost</dt><dd>{user.jobCount ? money(user.observedCostUsd) : 'No recorded runs'}</dd></div><div><dt>Jobs with unreported costs</dt><dd>{count(user.unknownCostJobs)}</dd></div></dl>{user.actorsUsed.length > 0 && <ul className="ra-actor-list">{user.actorsUsed.map(actor => <li key={actor}>{actor}</li>)}</ul>}<p className="ra-note">Actors are counted from recorded Apify provider runs, not multiplied by followed channels. Reported fees remain provisional after a run finishes. Builds, historical untracked runs and other operating costs are not included.{user.unknownCostJobs > 0 ? ' The observed cost is an incomplete subtotal.' : ''}</p></section>
    <details className="ra-record-details"><summary>Account reference</summary><p className="ra-mono">{user.id}</p></details>
  </>;
}

function Creators({ creators, total, route, pageSize, go, request, onSaved, reload }: { creators: CatalogueCreator[]; total: number; route: Route; pageSize?: number; go: (route: Route) => void; request: RequestAdmin; onSaved: (record: CatalogueCreator) => void; reload: () => void }) {
  const [selected, setSelected] = useState<string | null>(null), creator = creators.find(record => record.id === selected);
  if (creator) return <CreatorEditor key={creator.id} creator={creator} request={request} onSaved={onSaved} reload={reload} back={() => setSelected(null)} />;
  return <><div className="ra-list-tools"><SearchForm label="Search creator names" value={route.q} submit={q => go({ ...route, q, page: 0 })} /><p>{count(total)} canonical creators</p></div>{creators.length ? <TableRegion label="Creator catalogue; scroll for more columns"><table className="ra-table ra-catalogue-table"><thead><tr><th scope="col">Creator</th><th scope="col">Topics</th><th scope="col">Channels</th><th scope="col">Directory</th><th scope="col">Updated</th><th scope="col"><span className="sr-only">Edit</span></th></tr></thead><tbody>{creators.map(record => <tr key={record.id}><th scope="row"><button className="ra-person-button" onClick={() => setSelected(record.id)}>{record.name}</button><small>{record.kind === 'group' ? 'Studio / publishing group' : 'Person'} · {record.language}</small></th><td><div className="ra-topic-list">{record.topics.map(topic => <span key={topic}>{topic}</span>)}</div></td><td>{count(record.catalogue_channels?.length || 0)}<small>{[...new Set(record.catalogue_channels?.map(channel => channel.platform))].join(', ')}</small></td><td><Badge tone={record.is_listed ? 'green' : ''}>{record.is_listed ? 'Listed' : 'Hidden'}</Badge></td><td><DateText value={record.updated_at} /></td><td><button className="ra-button ra-button-small" onClick={() => setSelected(record.id)} aria-label={'Edit ' + record.name}>Edit / inspect</button></td></tr>)}</tbody></table></TableRegion> : <PanelMessage title={route.q ? 'No creators match this search' : 'The catalogue is empty'}><p>{route.q ? 'Try another public creator or publication name.' : 'Researched creators and channels will appear after a validated import.'}</p></PanelMessage>}<Paginator route={route} total={total} pageSize={pageSize} go={go} /></>;
}
function SaveFeedback({ error, saved, reload }: { error: ApiProblem | null; saved: boolean; reload: () => void }) {
  if (error) return <div className="ra-save-error" role="alert"><p>{error.message}</p>{error.status === 409 && <><p>Your edits were not saved because this record changed elsewhere.</p><button className="ra-button ra-button-small" type="button" onClick={reload}>Discard edits and reload latest</button></>}</div>;
  return saved ? <p className="ra-save-success" role="status"><Check size={16} aria-hidden="true" />Changes saved.</p> : null;
}
function CreatorEditor({ creator, request, onSaved, reload, back }: { creator: CatalogueCreator; request: RequestAdmin; onSaved: (record: CatalogueCreator) => void; reload: () => void; back: () => void }) {
  const [description, setDescription] = useState(creator.description), [topics, setTopics] = useState(creator.topics.join(', ')), [listed, setListed] = useState(creator.is_listed);
  const [saving, setSaving] = useState(false), [saved, setSaved] = useState(false), [error, setError] = useState<ApiProblem | null>(null), heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  const dirty = description !== creator.description || topics !== creator.topics.join(', ') || listed !== creator.is_listed;
  const submit = async (event: FormEvent) => {
    event.preventDefault(); if (saving) return; setError(null); setSaved(false);
    const cleanedTopics = [...new Set(topics.split(',').map(topic => topic.trim()).filter(Boolean))];
    if (description.trim().length < 10 || cleanedTopics.length > 10 || cleanedTopics.some(topic => topic.length > 60)) { setError({ status: 400, message: 'Use a description of at least 10 characters and up to 10 topics of 60 characters each.' }); return; }
    setSaving(true);
    try { const data = await request(new URLSearchParams(), { action: 'creator', id: creator.id, expectedUpdatedAt: creator.updated_at, description: description.trim(), topics: cleanedTopics, isListed: listed }); if (!data.record) throw new Error('Missing saved record'); const record = data.record as CatalogueCreator; setDescription(record.description); setTopics(record.topics.join(', ')); setListed(record.is_listed); onSaved(record); setSaved(true); }
    catch (problem) { if (!aborted(problem)) setError(asProblem(problem)); } finally { setSaving(false); }
  };
  return <><button className="ra-text-button ra-back" onClick={back}><ArrowLeft size={15} aria-hidden="true" />Back to catalogue</button><div className="ra-creator-heading"><div><h2 ref={heading} tabIndex={-1}>{creator.name}</h2><p>{creator.kind === 'group' ? 'Studio / publishing group' : 'Person'} · {creator.language} · Researched <DateText value={creator.researched_at} /></p></div>{creator.is_listed && <a className="ra-button" href={'/creators/' + encodeURIComponent(creator.slug) + '/'} target="_blank" rel="noopener noreferrer">View public page<ArrowUpRight size={14} aria-hidden="true" /></a>}</div><section className="ra-paper"><h3>Directory details</h3><form className="ra-form" onSubmit={event => void submit(event)} onChange={() => { setSaved(false); setError(null); }}><label htmlFor="ra-creator-description">Content focus<textarea id="ra-creator-description" disabled={saving} required minLength={10} maxLength={2000} rows={4} value={description} onChange={event => setDescription(event.target.value)} /></label><label htmlFor="ra-creator-topics">Topics, separated by commas<input id="ra-creator-topics" disabled={saving} maxLength={650} value={topics} onChange={event => setTopics(event.target.value)} /><span className="ra-field-note">Up to 10 topics. Describe the content without claims about audience size or results.</span></label><label className="ra-checkbox"><input type="checkbox" disabled={saving} checked={listed} onChange={event => setListed(event.target.checked)} />List this creator in the public directory</label><div className="ra-form-actions"><button className="ra-button ra-button-primary" type="submit" disabled={saving || !dirty}>{saving ? 'Saving…' : 'Save creator details'}</button><p>Public pages can take up to five minutes to reflect changes.</p></div><SaveFeedback error={error} saved={saved} reload={reload} /></form></section><section className="ra-paper"><div className="ra-section-top"><h3>Public channels and evidence</h3><span className="ra-muted">{count(creator.catalogue_channels?.length || 0)} channels</span></div><div className="ra-channel-list">{creator.catalogue_channels?.map(channel => <article key={channel.id}><div className="ra-section-top"><div><h4><External url={channel.url}>{channel.name || creator.name}</External></h4><p>{channel.platform} · {channel.handle} · {channel.language}</p></div><Badge>Collection planned</Badge></div><p>{channel.description}</p><p className="ra-note">{({ official_crosslink: 'Official website cross-link', official_profile: 'Official public profile', public_directory: 'Public directory evidence' })[channel.verification]} · Checked <DateText value={channel.researched_at} /></p><details><summary>Inspect account evidence ({channel.evidence.length})</summary><ul>{channel.evidence.map((evidence, index) => <li key={evidence.url + index}><External url={evidence.url}>{evidence.url}</External><p>{evidence.note}</p></li>)}</ul></details></article>)}</div><p className="ra-note">No posts or transcripts are implied by this research. Channel associations stay separate from studio membership and presenter credits.</p></section></>;
}

function Plans({ plans, health, request, onSaved, reload }: { plans: ProviderPlan[]; health?: Payload['health']; request: RequestAdmin; onSaved: (record: ProviderPlan) => void; reload: () => void }) {
  return <><div className="ra-planning-note"><Layers size={21} aria-hidden="true" /><div><strong>Plans are preparation.</strong><p>Provider choice, actor references and intended check intervals are saved here. Credentials, schedules and paid execution are not enabled by these controls.</p><div className="ra-badges"><Badge tone={health?.apifyEnabled ? 'green' : ''}>{health?.apifyEnabled ? 'Apify runtime available' : 'Apify runtime off'}</Badge><Badge>{health?.feedEnabled ? 'Manual feed collection available' : 'Manual feeds not configured'}</Badge><Badge>{health?.automaticScheduling ? 'Hourly checks available for enabled readers' : 'Automatic scheduling off'}</Badge></div></div></div>{plans.length ? <div className="ra-plan-list">{plans.map(plan => <PlanEditor key={plan.platform} plan={plan} request={request} onSaved={onSaved} reload={reload} />)}</div> : <PanelMessage title="No collection plans yet"><p>The researched provider options will appear after the catalogue plans are imported.</p></PanelMessage>}</>;
}
function PlanEditor({ plan, request, onSaved, reload }: { plan: ProviderPlan; request: RequestAdmin; onSaved: (record: ProviderPlan) => void; reload: () => void }) {
  const [provider, setProvider] = useState<ProviderPlan['provider']>(plan.provider), [actor, setActor] = useState(plan.actor_id || ''), [hours, setHours] = useState(String(plan.planned_check_hours)), [notes, setNotes] = useState(plan.notes);
  const [saving, setSaving] = useState(false), [saved, setSaved] = useState(false), [error, setError] = useState<ApiProblem | null>(null);
  const dirty = provider !== plan.provider || actor !== (plan.actor_id || '') || hours !== String(plan.planned_check_hours) || notes !== plan.notes;
  const submit = async (event: FormEvent) => {
    event.preventDefault(); if (saving) return; setError(null); setSaved(false); const interval = Number(hours);
    if (!Number.isInteger(interval) || interval < 1 || interval > 720) { setError({ status: 400, message: 'Choose an intended check interval from 1 to 720 hours.' }); return; }
    setSaving(true);
    try { const data = await request(new URLSearchParams(), { action: 'plan', id: plan.platform, expectedUpdatedAt: plan.updated_at, provider, actorId: actor.trim(), checkHours: interval, notes: notes.trim() }); if (!data.record) throw new Error('Missing saved plan'); const record = data.record as ProviderPlan; setProvider(record.provider); setActor(record.actor_id || ''); setHours(String(record.planned_check_hours)); setNotes(record.notes); onSaved(record); setSaved(true); }
    catch (problem) { if (!aborted(problem)) setError(asProblem(problem)); } finally { setSaving(false); }
  };
  const prefix = 'ra-plan-' + plan.platform.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  return <details className="ra-plan"><summary><span><strong>{plan.platform}</strong><small>{providerName(plan.provider)} · {plan.actor_id || 'No actor selected'}</small></span><span className="ra-plan-summary-right"><Badge>Plan only</Badge><ChevronRight size={18} aria-hidden="true" /></span></summary><div className="ra-plan-body"><div className="ra-quote"><div><strong>Published price reference</strong><p>{plan.quoted_usd === null ? 'No comparable price recorded' : money(plan.quoted_usd) + ' ' + plan.unit_label}</p></div><div>{plan.pricing_url && <External url={plan.pricing_url}>Pricing source</External>}<p className="ra-note">Checked <DateText value={plan.quote_checked_at} /></p></div></div><p className="ra-note">This is a researched unit price, not an actual bill or a complete operating-cost estimate. Different providers can charge for different returned records.</p><form className="ra-form" onSubmit={event => void submit(event)} onChange={() => { setSaved(false); setError(null); }}><div className="ra-form-columns"><label htmlFor={prefix + '-provider'}>Planned provider<select id={prefix + '-provider'} disabled={saving} value={provider} onChange={event => setProvider(event.target.value as ProviderPlan['provider'])}><option value="apify">Apify</option><option value="brightdata">Bright Data</option><option value="native_feed">Public feed</option><option value="undecided">To be decided</option></select></label><label htmlFor={prefix + '-hours'}>Intended interval, in hours<input id={prefix + '-hours'} disabled={saving} type="number" required min={1} max={720} step={1} value={hours} onChange={event => setHours(event.target.value)} /></label></div><label htmlFor={prefix + '-actor'}>Actor or collector reference<input id={prefix + '-actor'} disabled={saving} maxLength={160} value={actor} onChange={event => setActor(event.target.value)} placeholder="No collector selected" /><span className="ra-field-note">An identifier only. Saving it does not verify, install or run the collector.</span></label><label htmlFor={prefix + '-notes'}>Scope, gaps and cost notes<textarea id={prefix + '-notes'} disabled={saving} maxLength={4000} rows={5} value={notes} onChange={event => setNotes(event.target.value)} /></label><div className="ra-form-actions"><button className="ra-button ra-button-primary" type="submit" disabled={!dirty || saving}>{saving ? 'Saving…' : 'Save collection plan'}</button><p>Changing provider or collector clears its previous price reference.</p></div><SaveFeedback error={error} saved={saved} reload={reload} /></form></div></details>;
}

function Jobs({ jobs, total, pageSize, route, go }: { jobs: CollectionJobRecord[]; total: number; pageSize?: number; route: Route; go: (route: Route) => void }) {
  return <><div className="ra-job-filters"><label>Status<select value={route.status} onChange={event => go({ ...route, page: 0, status: event.target.value })}><option value="">All statuses</option>{['requested', 'running', 'succeeded', 'failed', 'blocked'].map(status => <option key={status} value={status}>{status}</option>)}</select></label><label>Provider<select value={route.provider} onChange={event => go({ ...route, page: 0, provider: event.target.value })}><option value="">All providers</option><option value="feed">Public feed</option><option value="apify">Apify</option><option value="brightdata">Bright Data</option></select></label><p>{count(total)} recorded {total === 1 ? 'job' : 'jobs'}</p></div>{route.user && <div className="ra-filter-note"><span>Showing jobs for the selected reader.</span><button onClick={() => go({ ...route, page: 0, user: '' })}>Clear reader filter</button><button onClick={() => go({ ...emptyRoute, section: 'user', id: route.user })}>View reader</button></div>}{jobs.length ? <TableRegion label="Collection jobs; scroll for more columns"><table className="ra-table ra-jobs-table"><thead><tr><th scope="col">Source</th><th scope="col">Requested</th><th scope="col">Provider / actor</th><th scope="col">Status</th><th scope="col">Results</th><th scope="col">Observed cost</th><th scope="col">Reference</th></tr></thead><tbody>{jobs.map(job => <tr key={job.id}><th scope="row"><External url={job.source_url}>{job.source_name || 'Unnamed source'}</External><small>{job.platform}</small></th><td><DateText value={job.created_at} /></td><td>{providerName(job.provider)}<small className="ra-wrap">{job.actor_id || 'No actor reference'}</small></td><td><Badge tone={job.status === 'succeeded' ? 'green' : job.status === 'failed' ? 'red' : job.status === 'blocked' ? 'amber' : ''}>{job.status}</Badge>{job.error_code && <small className="ra-wrap">{job.error_code}</small>}</td><td>{job.result_count === null ? <span className="ra-muted">Not reported</span> : count(job.result_count)}</td><td>{job.observed_cost_usd === null ? <span className="ra-unknown">Unknown</span> : money(job.observed_cost_usd)}<small>{job.cost_status}</small></td><td><details className="ra-job-reference"><summary>Details</summary><dl><RetrievalAttempts attempts={job.attempts} /><dt>Job</dt><dd>{job.id}</dd><dt>Reader</dt><dd><button className="ra-inline-link" onClick={() => go({ ...emptyRoute, section: 'user', id: job.user_id })}>{job.user_id}</button></dd><dt>Provider run</dt><dd>{job.provider_run_id || 'No provider run recorded'}</dd><dt>Finished</dt><dd><DateText value={job.finished_at} empty="Not finished / not recorded" /></dd></dl></details></td></tr>)}</tbody></table></TableRegion> : <PanelMessage title={route.status || route.provider || route.user ? 'No jobs match these filters' : 'Nothing collected in this ledger yet'}><p>{route.status || route.provider || route.user ? 'Change the filters to see other recorded collection requests.' : 'Future requests will show the source, reader, actor, result count and reported cost here. Creating catalogue pages or editing plans does not start a job.'}</p></PanelMessage>}<Paginator route={route} go={go} total={total} pageSize={pageSize} /><p className="ra-note">An unknown cost is not zero; reported fees can change after completion. Results are counted per job: controller totals can repeat child results, so their sum is not a count of unique updates. The ledger covers recorded requests from 21 October 2026 onward; it is not a historical provider invoice.</p></>;
}
function Audit({ events, total, pageSize, route, go }: { events: AdminAudit[]; total: number; pageSize?: number; route: Route; go: (route: Route) => void }) {
  const labels: Record<string, string> = { 'reader.viewed': 'Reader details viewed', 'readers.listed': 'Reader list viewed', 'creator.updated': 'Creator details edited', 'plan.updated': 'Collection plan edited' };
  return <>{events.length ? <TableRegion label="Administrative access and changes"><table className="ra-table"><thead><tr><th scope="col">Action</th><th scope="col">When</th><th scope="col">Administrator</th><th scope="col">Record reference</th></tr></thead><tbody>{events.map(event => <tr key={event.id}><th scope="row">{labels[event.action] || event.action}</th><td><DateText value={event.created_at} /><small>{new Date(event.created_at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</small></td><td className="ra-wrap">{event.admin_id}</td><td className="ra-wrap">{event.target_id || <span className="ra-muted">List access</span>}</td></tr>)}</tbody></table></TableRegion> : <PanelMessage title="No administrative events yet"><p>Viewing reader data and saving catalogue or provider-plan changes will create entries here.</p></PanelMessage>}<Paginator route={route} total={total} pageSize={pageSize} go={go} /><p className="ra-note">The log records account and record references. It does not copy email addresses, follow lists, credentials or source content.</p></>;
}
