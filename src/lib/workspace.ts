import { DELETION_EVENT, deletionMarkerKey, readDeletionMarker } from './account-deletion';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { useRecapAuth } from './auth';
import { createDefaultWorkspace, isFictionalUpdate, removeFictionalWorkspaceContent } from './fixtures';
import { applyFollowToggle, followReasons as reasonsFor, mergeCollection, mergeWorkspaceUpdates, normalizeSourceUrl, resolveFollowedSources, removeSourceCollection, saveSourceCollection, sanitizeSettings, sanitizeArchivedUpdate, sanitizeWorkspace, scopesFor, sourceCounts as countSources, sourceIdForUrl, unique, withSourceShortsPreference } from './domain';
import type { CollectionResult, ReaderSettings, Source, SourceUpdate, WorkspaceState } from './types';
import { fetchSourceMetadata, withSourceMetadata } from './source-images';
import { mergePipelineReaderCards, readPipelineReaderCards } from './pipeline-reader-cards';
import { mergeProcessingRefresh, processingChangePage, processingPollSince } from './processing-refresh';

export type SaveStatus = 'loading' | 'local' | 'saving' | 'saved' | 'error' | 'conflict';
interface Cache { state: WorkspaceState; updatedAt: string | null; dirty: boolean }
interface LoadedCache extends Cache { storedState: WorkspaceState }
interface View { owner: string; state: WorkspaceState; loaded: boolean }
interface Archive { owner: string; updates: SourceUpdate[]; error: string | null; loading?: boolean; initialLoading?: boolean }
const EMPTY_UPDATES: SourceUpdate[] = [];
const CACHE_PREFIX = 'therecap.workspace.v1.';
const cacheKey = (owner: string) => `${CACHE_PREFIX}${encodeURIComponent(owner)}`;
const blankWorkspace = (): WorkspaceState => ({ ...createDefaultWorkspace(), followedSourceIds: [], followScopes: [], savedUpdateIds: [], readLaterIds: [], customSources: [], importedUpdates: [] });

export function readWorkspaceCache(owner: string): LoadedCache | null {
  if (readDeletionMarker(owner)) return null;
  try {
    const raw = localStorage.getItem(cacheKey(owner));
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<Cache>;
    const storedState = removeFictionalWorkspaceContent(value.state);
    const state = sanitizeWorkspace(storedState);
    if (!state || !storedState) return null;
    const cache = { state: storedState, updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : null, dirty: value.dirty === true };
    // Migrate even an offline cache without marking a clean backup as a conflicting draft.
    if (storedState !== value.state) writeCache(owner, cache);
    return { ...cache, state, storedState };
  } catch { return null; }
}
function writeCache(owner: string, cache: Cache): boolean {
  if (readDeletionMarker(owner)) return false;
  try { localStorage.setItem(cacheKey(owner), JSON.stringify(cache)); return true; } catch { return false; }
}
const messageFor = (error: unknown) => error instanceof Error ? error.message : 'The workspace could not be saved. Please try again.';

/** Preserve unseen stored fields for edits; explicit reset/delete replaces the document. */
export function workspaceForPersistence(stored: WorkspaceState, previous: WorkspaceState, next: WorkspaceState, mode: 'edit' | 'replace' = 'edit'): WorkspaceState {
  if (mode === 'replace') return removeFictionalWorkspaceContent(next);
  const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
  const merge = (raw: unknown, before: unknown, after: unknown): unknown => {
    if (before === after) return raw;
    if (Array.isArray(raw) && Array.isArray(before) && Array.isArray(after)) {
      if (before.length === after.length && before.every((item, index) => item === after[index])) return raw;
      if ([...before, ...after].every(item => object(item) && typeof item.id === 'string')) {
        const oldItems = new Map(before.map(item => [item.id, item]));
        const storedItems = new Map(raw.filter(object).map(item => [item.id, item]));
        const nextIds = new Set(after.map(item => item.id));
        const edited = after.map(item => oldItems.has(item.id) && storedItems.has(item.id) ? merge(storedItems.get(item.id), oldItems.get(item.id), item) : item);
        // A display/validation limit is not a reader's instruction to delete unseen records.
        return [...edited, ...raw.filter(item => !object(item) || !oldItems.has(item.id) && !nextIds.has(item.id))];
      }
      if ([...before, ...after].every(item => typeof item === 'string')) {
        const visible = new Set(before), selected = new Set(after);
        return [...after, ...raw.filter(item => !visible.has(item) && !selected.has(item))];
      }
    }
    if (object(raw) && object(before) && object(after)) {
      const result = { ...raw };
      for (const key of Object.keys(before)) if (!(key in after)) delete result[key];
      for (const key of Object.keys(after)) if (!(key in before) || before[key] !== after[key]) result[key] = merge(raw[key], before[key], after[key]);
      return result;
    }
    return after;
  };
  return removeFictionalWorkspaceContent(merge(stored, previous, next) as WorkspaceState);
}

/** Select a cleaned snapshot without upgrading a stale local draft's cloud revision. */
export function prepareWorkspaceLoad(record: { state: unknown; updated_at: string } | null, cache: LoadedCache | null) {
  const storedRemote = record ? removeFictionalWorkspaceContent(record.state) as WorkspaceState : null;
  const remote = record ? sanitizeWorkspace(storedRemote) : null;
  if (record && !remote) throw new Error('Your saved workspace has an unsupported format. It has not been overwritten.');
  const updatedAt = record?.updated_at ?? null;
  const conflict = !!cache?.dirty && cache.updatedAt !== updatedAt;
  const state = cache?.dirty ? cache.state : remote ?? createDefaultWorkspace();
  const storedState = cache?.dirty ? cache.storedState : storedRemote ?? state;
  return { state, storedState, conflict, updatedAt, dirty: !conflict && (!!cache?.dirty || !record || storedRemote !== record.state) };
}

export const ARCHIVE_PAGE_SIZE = 24;
type ArchiveCursor = { id: string; published_at: string };
type ArchiveRow = ArchiveCursor & { record: unknown };
type ArchiveResult = { updates: SourceUpdate[]; rejected: number };
type ReadArchivePage = (cursor: ArchiveCursor | null, limit: number, signal: AbortSignal) => Promise<ArchiveRow[]>;

export async function readArchiveRecords(
  readPage: ReadArchivePage,
  knownSourceIds: string[],
  signal: AbortSignal,
  onProgress?: (result: ArchiveResult) => void,
): Promise<ArchiveResult> {
  const updates: SourceUpdate[] = [];
  const knownSources = new Set(knownSourceIds);
  let rejected = 0;
  let cursor: ArchiveCursor | null = null;
  let limit = ARCHIVE_PAGE_SIZE;
  for (;;) {
    signal.throwIfAborted();
    let rows: ArchiveRow[];
    try {
      rows = await readPage(cursor, limit, signal);
    } catch (error) {
      signal.throwIfAborted();
      // A dense page of long transcripts can still hit the database deadline.
      if (!(error instanceof Error && error.name === 'ArchiveStatementTimeout') || limit === 1) throw error;
      limit = Math.max(1, Math.floor(limit / 2));
      continue;
    }
    signal.throwIfAborted();
    for (const { record } of rows) {
      const cleaned = removeFictionalWorkspaceContent({ version: 1, importedUpdates: [record] });
      const update = sanitizeArchivedUpdate(cleaned.importedUpdates[0]);
      if (!update || isFictionalUpdate(update) || !knownSources.has(update.sourceId)) { rejected++; continue; }
      updates.push(update);
    }
    if (rows.length < limit) return { updates, rejected };
    const last = rows[rows.length - 1];
    cursor = { id: last.id, published_at: last.published_at };
    onProgress?.({ updates: [...updates], rejected });
  }
}

function readWorkspaceArchive(
  client: SupabaseClient,
  owner: string,
  sources: Source[],
  signal: AbortSignal,
  onProgress?: (result: ArchiveResult) => void,
): Promise<ArchiveResult> {
  const literal = (value: string) => JSON.stringify(value);
  return readArchiveRecords(async (cursor, limit, requestSignal) => {
    let query = client.from('reader_source_updates').select('id,published_at,record').eq('user_id', owner)
      .order('published_at', { ascending: false }).order('id', { ascending: true }).limit(limit);
    if (cursor) {
      const date = literal(cursor.published_at), id = literal(cursor.id);
      query = query.or(`published_at.lt.${date},and(published_at.eq.${date},id.gt.${id})`);
    }
    const result = await query.abortSignal(requestSignal);
    if (result.error) {
      const error = new Error(result.error.message);
      if (result.error.code === '57014') error.name = 'ArchiveStatementTimeout';
      throw error;
    }
    return result.data ?? [];
  }, sources.map(source => source.id), signal, onProgress);
}

function rejectedArchiveMessage(rejected: number): string | null {
  return rejected ? `${rejected} archived updates could not be displayed because their source or record is invalid. Your collection and other history are preserved.` : null;
}

export function useWorkspace() {
  const auth = useRecapAuth();
  const [, setDeletionEpoch] = useState(0);
  const suppressed = !!auth.ownerId && !!readDeletionMarker(auth.ownerId);
  const identityReady = !suppressed && auth.isLoaded && (!auth.isSignedIn || auth.identityStatus === 'ready' && !!auth.ownerId);
  const owner = auth.isSignedIn ? auth.ownerId ?? '' : 'guest';
  const boundary = JSON.stringify([auth.identityKey, owner, suppressed]);
  const boundaryRef = useRef(boundary);
  const generation = useRef(0);
  if (boundaryRef.current !== boundary) { boundaryRef.current = boundary; generation.current++; }
  const viewBoundary = useRef('');
  const authRef = useRef(auth); authRef.current = auth;
  const ownerRef = useRef(owner); ownerRef.current = identityReady ? owner : '';
  const [view, setView] = useState<View>(() => ({ owner: '', state: createDefaultWorkspace(), loaded: false }));
  const viewRef = useRef(view);
  const persistedState = useRef(view.state);
  const [archive, setArchive] = useState<Archive>({ owner: '', updates: [], error: null });
  const [pipelineCards, setPipelineCards] = useState<{ boundary: string; updates: SourceUpdate[]; error?: string }>();
  const pipelineCardsRef = useRef(pipelineCards); pipelineCardsRef.current = pipelineCards;
  const archiveRef = useRef(archive); archiveRef.current = archive;
  const archivedUpdates = identityReady && viewBoundary.current === boundary && archive.owner === owner ? archive.updates : EMPTY_UPDATES;
  const archiveError = (archive.owner === owner ? archive.error : null)
    ?? (pipelineCards?.boundary === boundary ? pipelineCards.error ?? null : null);
  const archiveRetryAbort = useRef<AbortController | null>(null);
  const archiveRequest = useRef(0);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('loading');
  const [error, setError] = useState<string | null>(null);
  const [loadRequest, setLoadRequest] = useState(0);
  const [archiveRefreshEpoch, setArchiveRefreshEpoch] = useState(0);
  const [pipelineRefreshEpoch, setPipelineRefreshEpoch] = useState(0);
  const [saveRequest, setSaveRequest] = useState(0);
  const dirty = useRef(false);
  const revision = useRef(0);
  const remoteTimestamp = useRef<string | null>(null);
  const remoteReady = useRef(false);
  const saving = useRef(false);
  const deleting = useRef(false);
  const discardCacheOnReload = useRef(false);
  const loadResolvers = useRef<Array<() => void>>([]);
  const sourceImageRequests = useRef(new Map<string, AbortController>());
  const attemptedSourceImages = useRef(new Set<string>());
  const [sourceImageTick, setSourceImageTick] = useState(0);
  const [sourceImageErrors, setSourceImageErrors] = useState<Record<string, boolean>>({});
  const isLoaded = identityReady && viewBoundary.current === boundary && view.owner === owner && view.loaded;
  const state = identityReady && viewBoundary.current === boundary && view.owner === owner ? view.state : createDefaultWorkspace();
  const sources = state.customSources;
  const creators = useMemo(() => state.customCreators ?? [], [state.customCreators]);
  const updates = useMemo(() => mergePipelineReaderCards(mergeWorkspaceUpdates(state.importedUpdates, archivedUpdates),
    identityReady && pipelineCards?.boundary === boundary ? pipelineCards.updates : EMPTY_UPDATES, state.followedSourceIds),
  [state.importedUpdates, archivedUpdates, identityReady, pipelineCards, boundary, state.followedSourceIds]);
  const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined;
  const supabaseKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined;
  const client = useMemo(() => {
    if (!supabaseUrl || !supabaseKey || !identityReady || owner === 'guest') return null;
    return createClient(supabaseUrl, supabaseKey, {
      accessToken: async () => {
        if (ownerRef.current !== owner || boundaryRef.current !== boundary) return null;
        const token = await authRef.current.getToken();
        return ownerRef.current === owner && boundaryRef.current === boundary ? token : null;
      },
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
  }, [supabaseUrl, supabaseKey, owner, boundary, identityReady]);

  const install = useCallback((next: View, storedState = next.state) => { viewBoundary.current = boundaryRef.current; viewRef.current = next; persistedState.current = storedState; setView(next); }, []);

  useEffect(() => {
    if (!identityReady) return;
    const current = ++generation.current;
    sourceImageRequests.current.forEach((controller, key) => { controller.abort(); attemptedSourceImages.current.delete(key); });
    sourceImageRequests.current.clear();
    attemptedSourceImages.current.clear();
    setSourceImageErrors({});
    archiveRetryAbort.current?.abort(); archiveRequest.current++;
    const abort = new AbortController();
    const cache = discardCacheOnReload.current ? null : readWorkspaceCache(owner);
    discardCacheOnReload.current = false;
    dirty.current = false; revision.current = 0; remoteTimestamp.current = cache?.updatedAt ?? null; remoteReady.current = false; saving.current = false; deleting.current = false;
    install({ owner, state: cache?.state ?? createDefaultWorkspace(), loaded: false }, cache?.storedState);
    setSaveStatus('loading'); setError(null); setArchive({ owner, updates: [], error: null });
    const finish = () => { if (generation.current === current) loadResolvers.current.splice(0).forEach(resolve => resolve()); };
    if (owner === 'guest') {
      const next = cache?.state ?? createDefaultWorkspace();
      install({ owner, state: next, loaded: true }, cache?.storedState);
      setSaveStatus('local');
      if (!writeCache(owner, { state: persistedState.current, updatedAt: null, dirty: false })) setError('Browser storage is unavailable. Changes will last only while this page stays open.');
      finish(); return () => abort.abort();
    }
    if (!client) {
      install({ owner, state: cache?.state ?? createDefaultWorkspace(), loaded: true }, cache?.storedState);
      setSaveStatus('error'); setError('Cloud saving is not configured. Changes can be kept in this browser, but are not saved to your account.');
      finish(); return () => abort.abort();
    }
    void (async () => {
      try {
        const { data, error: loadError } = await client.from('reader_workspaces').select('state,updated_at').eq('user_id', owner).abortSignal(abort.signal).maybeSingle();
        if (loadError) throw new Error(`Could not load your cloud workspace: ${loadError.message}`);
        if (generation.current !== current || (ownerRef.current !== owner || boundaryRef.current !== boundary)) return;
        const loaded = prepareWorkspaceLoad(data, cache);
        remoteTimestamp.current = loaded.updatedAt;
        remoteReady.current = true;
        const { state: next, storedState: storedNext, conflict } = loaded;
        dirty.current = loaded.dirty;
        const request = archiveRequest.current;
        const stillCurrent = () => generation.current === current && ownerRef.current === owner && boundaryRef.current === boundary && archiveRequest.current === request && !abort.signal.aborted;
        let installed = false;
        const showWorkspace = () => {
          if (installed) return;
          installed = true;
          install({ owner, state: next, loaded: true }, storedNext);
          if (conflict) {
            // Keep the draft's original revision so it cannot overwrite an unseen cloud revision.
            remoteTimestamp.current = cache!.updatedAt;
            remoteReady.current = false;
            setSaveStatus('conflict'); setError('Your cloud workspace changed elsewhere. This browser’s changes are kept locally. Export them before loading the cloud version.');
          } else {
            setSaveStatus(dirty.current ? 'saving' : 'saved');
            writeCache(owner, { state: storedNext, updatedAt: remoteTimestamp.current, dirty: dirty.current });
            if (dirty.current) setSaveRequest(value => value + 1);
          }
        };
        if (Array.isArray(next.sourceCollections)) {
          try {
            const { updates, rejected } = await readWorkspaceArchive(client, owner, next.customSources, abort.signal, page => {
              if (!stillCurrent() || deleting.current) return;
              setArchive({ owner, updates: page.updates, error: null, loading: true, initialLoading: true });
              showWorkspace();
            });
            if (!stillCurrent() || deleting.current) return;
            setArchive({ owner, updates, error: rejectedArchiveMessage(rejected) });
          } catch (archiveLoadError) {
            if (!stillCurrent() || deleting.current) return;
            setArchive(previous => ({ owner, updates: previous.owner === owner ? previous.updates : [], error: `Collected history could not be loaded: ${messageFor(archiveLoadError)} Your sources and collection are preserved. Retry to refresh history only.` }));
          }
        }
        if (stillCurrent()) showWorkspace();
      } catch (loadError) {
        if (generation.current !== current || (ownerRef.current !== owner || boundaryRef.current !== boundary) || abort.signal.aborted) return;
        install({ owner, state: cache?.state ?? createDefaultWorkspace(), loaded: true }, cache?.storedState);
        setSaveStatus('error'); setError(messageFor(loadError));
      } finally { finish(); }
    })();
    return () => { abort.abort(); if (generation.current === current) generation.current++; };
  }, [owner, boundary, identityReady, client, loadRequest, install]);

  // Keep the derived cards out of saved workspace state and the legacy archive refresh.
  const hasFollowedYouTube = sources.some(source => source.platform === 'YouTube' && state.followedSourceIds.includes(source.id));
  useEffect(() => {
    if (!isLoaded || owner === 'guest' || saveStatus !== 'saved' || !hasFollowedYouTube) return;
    const abort = new AbortController();
    const stillCurrent = () => !abort.signal.aborted && ownerRef.current === owner && boundaryRef.current === boundary && !deleting.current;
    void (async () => {
      try {
        const token = await authRef.current.getToken();
        if (!token || !stillCurrent()) return;
        const published = await readPipelineReaderCards(token, abort.signal);
        if (stillCurrent()) setPipelineCards({ boundary, updates: published });
      } catch {
        if (stillCurrent()) setPipelineCards(previous => ({ boundary, updates: previous?.boundary === boundary ? previous.updates : [],
          error: 'Published videos could not be refreshed. Retry to load the latest history.' }));
      }
    })();
    return () => abort.abort();
  }, [isLoaded, owner, boundary, saveStatus, loadRequest, archiveRefreshEpoch, pipelineRefreshEpoch, hasFollowedYouTube]);

  // A serialized conditional update prevents stale tabs from silently winning.
  useEffect(() => {
    if (!isLoaded || owner === 'guest' || !client || !dirty.current || !remoteReady.current || saving.current || deleting.current) return;
    const current = generation.current;
    const timer = setTimeout(() => {
      if (current !== generation.current || (ownerRef.current !== owner || boundaryRef.current !== boundary) || saving.current || deleting.current || !dirty.current) return;
      const snapshot = persistedState.current;
      const snapshotRevision = revision.current;
      const expected = remoteTimestamp.current;
      saving.current = true; setSaveStatus('saving');
      void (async () => {
        try {
          const result = expected
            ? await client.from('reader_workspaces').update({ state: snapshot }).eq('user_id', owner).eq('updated_at', expected).select('updated_at').maybeSingle()
            : await client.from('reader_workspaces').insert({ user_id: owner, state: snapshot }).select('updated_at').single();
          if (generation.current !== current || (ownerRef.current !== owner || boundaryRef.current !== boundary)) return;
          if (result.error) {
            if (result.error.code === '23505') {
              remoteReady.current = false; setSaveStatus('conflict'); setError('Another tab created a cloud workspace first. Export this browser’s changes, then load the cloud version.'); return;
            }
            throw new Error(`Cloud save failed: ${result.error.message}`);
          }
          if (!result.data) {
            remoteReady.current = false; setSaveStatus('conflict'); setError('Your cloud workspace changed in another tab. Export your changes, then load the cloud version.'); return;
          }
          remoteTimestamp.current = result.data.updated_at;
          dirty.current = revision.current !== snapshotRevision;
          const cached = writeCache(owner, { state: persistedState.current, updatedAt: remoteTimestamp.current, dirty: dirty.current });
          setError(cached ? null : 'Saved to your account. Browser backup is unavailable on this device.');
          setSaveStatus(dirty.current ? 'saving' : 'saved');
        } catch (saveError) {
          if (generation.current !== current || (ownerRef.current !== owner || boundaryRef.current !== boundary)) return;
          setSaveStatus('error'); setError(messageFor(saveError));
        } finally {
          if (generation.current === current) {
            saving.current = false;
            // Do not spin on a network failure. New changes or Retry initiate another attempt.
            if (dirty.current && revision.current !== snapshotRevision && remoteReady.current) setSaveRequest(value => value + 1);
          }
        }
      })();
    }, 450);
    return () => clearTimeout(timer);
  }, [view, isLoaded, owner, client, saveRequest, boundary]);

  const mutate = useCallback((change: (previous: WorkspaceState) => WorkspaceState, mode: 'edit' | 'replace' = 'edit'): boolean => {
    if ((ownerRef.current !== owner || boundaryRef.current !== boundary) || !authRef.current.isLoaded || !viewRef.current.loaded || viewRef.current.owner !== ownerRef.current || deleting.current) return false;
    try {
      const next = change(viewRef.current.state);
      const storedNext = workspaceForPersistence(persistedState.current, viewRef.current.state, next, mode);
      // Bound the early JSON workspace rather than losing old content silently.
      if (new Blob([JSON.stringify(storedNext)]).size > 2_000_000) throw new Error('This early workspace has reached its storage limit. Export before collecting more content.');
      revision.current++; dirty.current = ownerRef.current !== 'guest';
      const nextView = { owner: ownerRef.current, state: next, loaded: true };
      install(nextView, storedNext);
      const cached = writeCache(nextView.owner, { state: storedNext, updatedAt: remoteTimestamp.current, dirty: dirty.current });
      if (nextView.owner === 'guest') {
        setSaveStatus(cached ? 'local' : 'error'); setError(cached ? null : 'Browser storage is full or unavailable. These changes are only held in this open page.');
      } else if (remoteReady.current) { setError(null); setSaveStatus('saving'); }
      else if (!cached) { setError('Cloud saving and browser backup are unavailable. Changes are only held in this open page; export them before leaving.'); }
      else { setError(previous => previous ?? 'Changes are kept in this browser; cloud saving is unavailable.'); }
      return true;
    } catch (mutationError) { setError(messageFor(mutationError)); return false; }
  }, [install, owner, boundary]);

  // Identity metadata is fetched once per missing channel, serially, without collecting updates.
  useEffect(() => {
    if (!isLoaded || sourceImageRequests.current.size) return;
    const keyFor = (source: Source) => JSON.stringify([owner, source.id, source.url]);
    const source = state.customSources.find(item => item.platform === 'YouTube' && !item.avatarUrl && !attemptedSourceImages.current.has(keyFor(item)));
    if (!source) return;
    const key = keyFor(source), controller = new AbortController(), current = generation.current;
    attemptedSourceImages.current.add(key); sourceImageRequests.current.set(key, controller);
    void fetchSourceMetadata(source, controller.signal).then(metadata => {
      if (controller.signal.aborted || generation.current !== current || (ownerRef.current !== owner || boundaryRef.current !== boundary)) return;
      if (withSourceMetadata(viewRef.current.state, source, metadata) !== viewRef.current.state) mutate(previous => withSourceMetadata(previous, source, metadata));
      setSourceImageErrors(previous => ({ ...previous, [source.id]: false }));
    }).catch(() => {
      if (!controller.signal.aborted && generation.current === current && (ownerRef.current === owner && boundaryRef.current === boundary)) setSourceImageErrors(previous => ({ ...previous, [source.id]: true }));
    }).finally(() => {
      if (sourceImageRequests.current.get(key) === controller) sourceImageRequests.current.delete(key);
      if (!controller.signal.aborted && generation.current === current && (ownerRef.current === owner && boundaryRef.current === boundary)) setSourceImageTick(value => value + 1);
    });
  }, [isLoaded, owner, state.customSources, sourceImageTick, mutate, boundary]);
  useEffect(() => {
    setSourceImageErrors({});
    attemptedSourceImages.current.clear();
    return () => { sourceImageRequests.current.forEach((controller, key) => { controller.abort(); attemptedSourceImages.current.delete(key); }); sourceImageRequests.current.clear(); };
  }, [owner, boundary]);
  const retrySourceImage = useCallback((source: Source) => {
    attemptedSourceImages.current.delete(JSON.stringify([owner, source.id, source.url]));
    setSourceImageErrors(previous => ({ ...previous, [source.id]: false }));
    setSourceImageTick(value => value + 1);
  }, [owner, boundary]);
  const toggleSource = useCallback((id: string) => { mutate(previous => applyFollowToggle(previous, { kind: 'source', id }, previous.customCreators ?? [], previous.customSources)); }, [mutate]);
  const toggleCreator = useCallback((id: string) => { mutate(previous => applyFollowToggle(previous, { kind: 'creator', id }, previous.customCreators ?? [], previous.customSources)); }, [mutate]);
  const toggleSaved = useCallback((id: string) => { mutate(previous => ({ ...previous, savedUpdateIds: previous.savedUpdateIds.includes(id) ? previous.savedUpdateIds.filter(saved => saved !== id) : [...previous.savedUpdateIds, id] })); }, [mutate]);
  const toggleReadLater = useCallback((id: string) => { mutate(previous => ({ ...previous, readLaterIds: previous.readLaterIds.includes(id) ? previous.readLaterIds.filter(saved => saved !== id) : [...previous.readLaterIds, id] })); }, [mutate]);
  const updateSettings = useCallback((settings: Partial<ReaderSettings>) => mutate(previous => ({ ...previous, settings: sanitizeSettings({ ...previous.settings, ...settings }) })), [mutate]);
  const setSourceShowShorts = useCallback((id: string, enabled: boolean) => mutate(previous => withSourceShortsPreference(previous, id, enabled)), [mutate]);
  const selectSourceCollection = useCallback((id?: string) => mutate(previous => {
    if (id && !previous.sourceCollections?.some(collection => collection.id === id)) throw new Error('This collection no longer exists.');
    const { activeCollectionId: _previousId, ...rest } = previous;
    return { ...rest, ...(id ? { activeCollectionId: id } : {}) };
  }), [mutate]);
  const saveCollection = useCallback((name: string, sourceIds: string[], id?: string) => mutate(previous => {
    const existing = previous.sourceCollections?.find(collection => collection.id === id);
    return saveSourceCollection(previous, { id: existing?.id ?? `collection-${crypto.randomUUID()}`, name, sourceIds, createdAt: existing?.createdAt ?? new Date().toISOString() }, previous.customSources);
  }), [mutate]);
  const deleteSourceCollection = useCallback((id: string) => mutate(previous => removeSourceCollection(previous, id)), [mutate]);
  const addSource = useCallback((input: string): { source?: Source; added?: boolean; error?: string } => {
    try {
      if (!viewRef.current.loaded || viewRef.current.owner !== ownerRef.current) throw new Error('Wait for your workspace to finish loading.');
      const normalized = normalizeSourceUrl(input);
      const currentSources = viewRef.current.state.customSources;
      const existing = currentSources.find(source => source.url === normalized.url);
      if (existing) {
        const ok = mutate(previous => {
          const next = previous.followedSourceIds.includes(existing.id) ? previous : applyFollowToggle(previous, { kind: 'source', id: existing.id }, previous.customCreators ?? [], currentSources);
          return { ...next, sourceCollections: next.sourceCollections?.map(collection => collection.id === next.activeCollectionId ? { ...collection, sourceIds: unique([...collection.sourceIds, existing.id]) } : collection) };
        });
        return ok ? { source: existing, added: false } : { error: 'This source could not be added to your current selection.' };
      }
      let id = sourceIdForUrl(normalized.url);
      for (let suffix = 1; currentSources.some(source => source.id === id); suffix++) id = `${sourceIdForUrl(normalized.url)}-${suffix}`;
      const source: Source = { ...normalized, id, creatorIds: [], status: 'pending', description: 'Added by you. Content and supported formats have not been checked yet.' };
      const ok = mutate(previous => {
        const customSources = [...previous.customSources, source];
        const next = applyFollowToggle({ ...previous, customSources }, { kind: 'source', id }, previous.customCreators ?? [], customSources);
        return { ...next, sourceCollections: next.sourceCollections?.map(collection => collection.id === next.activeCollectionId ? { ...collection, sourceIds: unique([...collection.sourceIds, id]) } : collection) };
      });
      return ok ? { source, added: true } : { error: 'The source was not added. Check the workspace message and your source allowance.' };
    } catch (addError) { const message = messageFor(addError); setError(message); return { error: message }; }
  }, [mutate]);
  const importCollection = useCallback((result: CollectionResult) => mutate(previous => {
    if (!previous.customSources.some(source => source.id === result.source.id && new URL(source.url).href === new URL(result.source.url).href)) throw new Error('This source is no longer in the workspace. The collection was not imported.');
    return mergeCollection(previous, result);
  }), [mutate]);
  const setSourceStatus = useCallback((id: string, status: Source['status']) => { mutate(previous => ({ ...previous, customSources: previous.customSources.map(source => source.id === id ? { ...source, status } : source) })); }, [mutate]);
  // One server transaction checks the expected workspace revision before changing either store.
  const clearStoredWorkspace = useCallback(async (next: WorkspaceState | null): Promise<boolean> => {
    if ((ownerRef.current !== owner || boundaryRef.current !== boundary) || !viewRef.current.loaded || viewRef.current.owner !== owner) return false;
    if (owner === 'guest') {
      const state = next ?? blankWorkspace();
      const ok = mutate(() => state, 'replace');
      if (!next && ok) { try { localStorage.removeItem(cacheKey(owner)); } catch { /* Empty in-memory state remains. */ } }
      return ok;
    }
    const expected = remoteTimestamp.current;
    if (!client || !remoteReady.current || !expected || saving.current || deleting.current || dirty.current) { setError('Wait for your current changes to save, or load the cloud workspace before clearing collected history.'); return false; }
    const current = generation.current;
    archiveRetryAbort.current?.abort(); archiveRequest.current++;
    saving.current = true; deleting.current = true; setSaveStatus('saving');
    try {
      const result = await client.rpc('clear_reader_workspace', { p_expected_updated_at: expected, p_next_state: next });
      if (generation.current !== current || (ownerRef.current !== owner || boundaryRef.current !== boundary)) return false;
      if (result.error) {
        if (result.error.code === 'PT409') { remoteReady.current = false; setSaveStatus('conflict'); setError('Your cloud workspace changed elsewhere. Nothing was cleared. Export your changes, then load the saved version.'); return false; }
        throw new Error(`Could not clear your workspace: ${result.error.message}`);
      }
      const updatedAt = result.data?.updatedAt;
      if (next && (typeof updatedAt !== 'string' || !Number.isFinite(Date.parse(updatedAt)))) throw new Error('The server did not confirm the workspace revision. Reload before making further changes.');
      dirty.current = false; remoteTimestamp.current = next ? updatedAt : null; revision.current++;
      setArchive({ owner, updates: [], error: null });
      const state = next ?? blankWorkspace();
      install({ owner, state, loaded: true });
      if (next) writeCache(owner, { state, updatedAt, dirty: false });
      else { try { localStorage.removeItem(cacheKey(owner)); } catch { /* Cloud deletion succeeded. */ } }
      setArchiveRefreshEpoch(value => value + 1);
      setSaveStatus('saved'); setError(null); return true;
    } catch (clearError) {
      if (generation.current === current) { setSaveStatus('error'); setError(messageFor(clearError)); }
      return false;
    } finally {
      if (generation.current === current) {
        saving.current = false;
        deleting.current = false;
        setArchive(previous => previous.owner === owner && previous.loading ? {
          owner, updates: previous.updates,
          error: previous.error ?? 'Collected history could not be loaded: The archive read was interrupted. Your sources and collection are preserved. Retry to refresh history only.',
        } : previous);
      }
    }
  }, [client, install, mutate, owner, boundary]);
  const resetWorkspace = useCallback(() => clearStoredWorkspace({ ...createDefaultWorkspace(), sourceCollections: [] }), [clearStoredWorkspace]);
  const deleteWorkspace = useCallback(() => clearStoredWorkspace(null), [clearStoredWorkspace]);
  const exportWorkspace = useCallback(() => {
    if (!viewRef.current.loaded || viewBoundary.current !== boundaryRef.current || viewRef.current.owner !== ownerRef.current) return JSON.stringify({ notice: 'Wait for your current workspace to finish loading before exporting.' });
    const currentArchive = archiveRef.current.owner === ownerRef.current ? archiveRef.current : undefined;
    const currentPipeline = pipelineCardsRef.current?.boundary === boundaryRef.current ? pipelineCardsRef.current : undefined;
    const archiveNotice = currentArchive?.error ?? currentPipeline?.error ?? (currentArchive?.loading ? 'The collected history is still loading. This export contains only the records loaded so far.' : null);
    return JSON.stringify({
      ...persistedState.current,
      archivedUpdates: mergePipelineReaderCards(currentArchive?.updates ?? [], currentPipeline?.updates ?? [], persistedState.current.followedSourceIds),
      ...(archiveNotice ? { archiveNotice } : {}),
      exportedAt: new Date().toISOString(),
      notice: 'Contains your private workspace and collected source material. Collection does not establish complete coverage or AI analysis.',
    }, null, 2);
  }, []);
  const reloadWorkspace = useCallback((): Promise<void> => {
    discardCacheOnReload.current = true;
    return new Promise(resolve => { loadResolvers.current.push(resolve); setLoadRequest(value => value + 1); });
  }, []);
  const retrySave = useCallback(() => {
    if (!authRef.current.ownerId && authRef.current.isSignedIn) { authRef.current.retryIdentity(); return; }
    if (!remoteReady.current && ownerRef.current !== 'guest') { setLoadRequest(value => value + 1); return; }
    setSaveRequest(value => value + 1);
  }, []);

  const retryArchive = useCallback(async (): Promise<void> => {
    if (!client || (ownerRef.current !== owner || boundaryRef.current !== boundary) || !viewRef.current.loaded || viewRef.current.owner !== owner || deleting.current) return;
    archiveRetryAbort.current?.abort();
    const abort = new AbortController(); archiveRetryAbort.current = abort;
    const current = generation.current, request = ++archiveRequest.current;
    const stillCurrent = () => !abort.signal.aborted && (ownerRef.current === owner && boundaryRef.current === boundary) && generation.current === current && archiveRequest.current === request;
    setArchive(previous => previous.owner === owner ? { ...previous, loading: true } : { owner, updates: [], error: null, loading: true });
    setPipelineRefreshEpoch(value => value + 1);
    try {
      const { updates, rejected } = await readWorkspaceArchive(client, owner, viewRef.current.state.customSources, abort.signal);
      if (stillCurrent()) setArchive({ owner, updates, error: rejectedArchiveMessage(rejected) });
    } catch (archiveLoadError) {
      if (stillCurrent()) setArchive(previous => ({ owner, updates: previous.owner === owner ? previous.updates : [], error: `Collected history could not be loaded: ${messageFor(archiveLoadError)} Your sources, local changes and collection are preserved. Retry to refresh history only.` }));
    } finally { if (archiveRetryAbort.current === abort) archiveRetryAbort.current = null; }
  }, [client, owner, boundary]);
  useEffect(() => () => { archiveRetryAbort.current?.abort(); }, []);

  const archiveInitializing = archive.owner === owner && archive.initialLoading === true;
  // Poll a small private archive-change projection while visible, then read only changed
  // archive IDs through the reader's own RLS. Background analysis never edits a
  // local workspace draft, and account/reset changes invalidate in-flight work.
  useEffect(() => {
    if (!isLoaded || !client || owner === 'guest' || archiveInitializing) return;
    const current = generation.current;
    const abort = new AbortController();
    let busy = false;
    let since = '1970-01-01T00:00:00.000Z';
    let completedPolls = 0;
    const stillCurrent = () => !abort.signal.aborted && generation.current === current && (ownerRef.current === owner && boundaryRef.current === boundary) && !deleting.current;
    const refresh = async () => {
      if (busy || archiveRetryAbort.current || document.visibilityState === 'hidden' || !stillCurrent()) return;
      busy = true;
      const readRequest = ++archiveRequest.current;
      const readIsCurrent = () => stillCurrent() && archiveRequest.current === readRequest;
      try {
        const token = await authRef.current.getToken();
        if (!token || !readIsCurrent()) return;
        let until: string | undefined;
        let cursor: { updatedAt: string; id: string } | null = null;
        for (let pageNumber = 0; pageNumber < 100 && readIsCurrent(); pageNumber++) {
          const query = new URLSearchParams({ mode: 'archive', since });
          if (until) query.set('until', until);
          if (cursor) { query.set('afterUpdatedAt', cursor.updatedAt); query.set('afterId', cursor.id); }
          const response = await fetch('/api/content-analysis-status?' + query, { headers: { authorization: 'Bearer ' + token }, signal: AbortSignal.any([abort.signal, AbortSignal.timeout(15_000)]) });
          if (!response.ok) throw new Error('Processing changes are temporarily unavailable.');
          const page = processingChangePage(await response.json());
          if (!readIsCurrent()) return;
          if (until && until !== page.windowEnd) throw new Error('Processing status window changed.');
          until = page.windowEnd;
          if (page.updateIds.length) {
            const result = await client.from('reader_source_updates').select('record').eq('user_id', owner).in('id', page.updateIds).abortSignal(AbortSignal.any([abort.signal, AbortSignal.timeout(15_000)]));
            if (result.error) throw new Error('Processed updates could not be refreshed.');
            if (!readIsCurrent()) return;
            setArchive(previous => previous.owner !== owner || !readIsCurrent() ? previous : { ...previous,
              updates: mergeProcessingRefresh(previous.updates, result.data.map(row => row.record), page.updateIds, viewRef.current.state.customSources.map(source => source.id)) });
          }
          cursor = page.nextCursor;
          if (!cursor) { since = processingPollSince(until, ++completedPolls); break; }
          if (pageNumber === 99) throw new Error('Processing status pagination limit reached.');
        }
      } catch { /* Keep existing content and retry; no workspace write or model call. */ }
      finally { busy = false; }
    };
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, 60_000);
    const onVisible = () => { if (document.visibilityState !== 'hidden') void refresh(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { abort.abort(); window.clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [client, isLoaded, owner, loadRequest, archiveRefreshEpoch, archiveInitializing, boundary]);

  // A same-tab request or another tab's marker fences callbacks synchronously,
  // before React renders. A lost POST reply keeps the original pending identity;
  // only a definitive pre-write refusal can lift provisional suppression.
  useEffect(() => {
    const onDeletion = (event: Event) => {
      if (event.type === 'storage' && (event as StorageEvent).key !== deletionMarkerKey(owner)) return;
      if (readDeletionMarker(owner)) {
        ownerRef.current = ''; generation.current++; remoteReady.current = false;
        dirty.current = false; deleting.current = true;
        archiveRetryAbort.current?.abort(); archiveRequest.current++;
        sourceImageRequests.current.forEach(controller => controller.abort());
        sourceImageRequests.current.clear();
      }
      setDeletionEpoch(value => value + 1);
    };
    window.addEventListener(DELETION_EVENT, onDeletion);
    window.addEventListener('storage', onDeletion);
    return () => { window.removeEventListener(DELETION_EVENT, onDeletion); window.removeEventListener('storage', onDeletion); };
  }, [owner]);

  // A changed tab is deliberately surfaced rather than merged without a user's knowledge.
  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== cacheKey(owner) || !isLoaded || owner === 'guest') return;
      remoteReady.current = false;
      setSaveStatus('conflict'); setError('This workspace changed in another browser tab. Export pending changes before loading the latest version.');
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, [owner, isLoaded, boundary]);

  // Normalize the derived inventory whenever legacy state did not carry scope intent.
  const followed = unique(resolveFollowedSources(scopesFor(state), creators, sources));
  const exposedState = followed.join('|') === state.followedSourceIds.join('|') ? state : { ...state, followedSourceIds: followed };
  return { state: exposedState, sources, updates, creators, isLoaded, accountSuppressed: suppressed, saveStatus: isLoaded ? saveStatus : 'loading' as SaveStatus, error: [auth.identityError, error, archiveError].filter(Boolean).join(' ') || null, archiveError, archiveLoading: archive.owner === owner && archive.loading === true,
    sourceCounts: countSources(exposedState, sources, updates), toggleSource, toggleCreator, sourceImageErrors, retrySourceImage,
    isCreatorFollowed: (id: string) => scopesFor(state).some(scope => scope.kind === 'creator' && scope.id === id),
    followReasons: (id: string) => reasonsFor(state, id, creators),
    selectSourceCollection, saveCollection, deleteSourceCollection, toggleSaved, toggleReadLater, updateSettings, setSourceShowShorts, addSource, importCollection, setSourceStatus, resetWorkspace, deleteWorkspace, exportWorkspace, retrySave, retryArchive, reloadWorkspace };
}
