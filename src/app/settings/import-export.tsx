import {useQueryClient} from '@tanstack/react-query';
import {Link} from '../nav';
import {useEffect, useRef, useState, type ChangeEvent, type DragEvent} from 'react';

import {useI18n, useT, type MessageKey} from '../../i18n';
import {
  chunkCards,
  IMPORT_LIMITS,
  parseTrelloExport,
  slimTrelloExport,
  type ImportPlan,
  type ImportSummary,
  type ImportWarning,
  warningsWithZip,
  type SplitList,
} from '../../lib/trello-import';
import {Button, buttonClass, DataTable, EmptyState, Icon, LoadingBlock, Notice, ProgressBar, useToast} from '../../portal/ui';
import {ApiError, call} from '../api';
import {dryRunMatches} from './import-binding';
import {useWriteCooldown} from '../write-cooldown';
import {useWorkspace} from '../workspace';
import {SettingsPage, SettingsRow, SettingsSection} from './parts';
import {ImportCards} from './import-cards';
import {AttachmentZipField, FilesProgress, openZip, planFiles, useFileUploads, ZipRefused, type FilesPlan} from './import-files';
import {readEntry, type ZipIndex} from './zip-browser';
import {boardJsonEntry, dropReplacedLinks, trelloFileRefs, type FileRef} from '../../lib/import-files';
import {WorkspaceExport} from './workspace-export';

type DryRun = {canImport: boolean; problems: {code: string; limit?: number; value?: number}[]};
type Loaded = {workspaceId: number; fileName: string; plan: ImportPlan; summary: ImportSummary; warnings: ImportWarning[]; splits: SplitList[]; dry: DryRun; importId: string; fileRefs: FileRef[]};
type Stage = 'idle' | 'checking' | 'ready' | 'importing' | 'failed' | 'done';
type Row = {key: string; label: string; count: number};

const newImportId = () => crypto.randomUUID();
const isZip = (file: File) => /\.zip$/i.test(file.name) || /zip/i.test(file.type);

/**
 * Item 22: a Trello Premium export ZIP holds the board's JSON next to its attachment files. The one `*.json` in it is
 * the board; the rest of the ZIP is the attachment files (matched to the cards like a ZIP picked under "Attachment files").
 */
async function boardFromZip(file: File): Promise<{text: string; files: ZipIndex}> {
  const zip = await openZip(file);
  const found = boardJsonEntry(zip.files, IMPORT_LIMITS.fileBytes);
  if ('error' in found) throw new ZipRefused(found.error === 'none' ? 'importExport.zip.noJson' : found.error === 'many' ? 'importExport.zip.manyJson' : 'importExport.file.tooBig');
  const entry = found.entry;
  const text = await (await readEntry(file, entry, 'application/json', undefined, IMPORT_LIMITS.fileBytes)).text();
  return {text, files: {...zip, files: zip.files.filter(f => f !== entry)}};
}

/** A failed chunk is tried again this many times (same payload: the server skips what it already has). */
const RETRIES = 2;

/**
 * Settings > Import and export. The file is read and checked IN THE BROWSER (`parseTrelloExport`), the server answers a dry run
 * (plan caps, rights; it writes nothing), then the board is created and its cards go in small batches. Every request is
 * idempotent under one `importId`, so "Retry import" after a failure never duplicates anything.
 */
export function ImportExport() {
  const t = useT();
  const {errorMessage} = useI18n();
  const toast = useToast();
  const queryClient = useQueryClient();
  const {current, pending} = useWorkspace();
  const input = useRef<HTMLInputElement>(null);
  const [stage, setStage] = useState<Stage>('idle');
  const [fileError, setFileError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [progress, setProgress] = useState({done: 0, total: 0, starting: false});
  const [failure, setFailure] = useState<string | null>(null);
  const [result, setResult] = useState<{boardId: number; cards: number} | null>(null);
  // Item 20: the optional ZIP of attachment files, matched to the cards by file name, uploaded after the cards.
  const [files, setFiles] = useState<FilesPlan | null>(null);
  const uploads = useFileUploads();
  // The board made by this import, kept so a retry resumes it (the server also remembers it by `importId`).
  const boardOf = useRef<{id: number; lanes: Record<string, number>} | null>(null);
  // Chunks the server confirmed for that board: a retry goes on from the next one instead of resending them all.
  const confirmed = useRef(0);

  const canImport = current?.role === 'owner' || current?.role === 'admin' || current?.role === 'member';
  const cooldown = useWriteCooldown();
  // The dry run belongs to the workspace it was run for: another workspace starts over (the file is picked again).
  const stale = loaded !== null && !dryRunMatches(loaded, current?.id) && stage !== 'importing' && stage !== 'checking';
  useEffect(() => {
    if (!stale) return;
    setLoaded(null);
    setResult(null);
    setFailure(null);
    boardOf.current = null;
    confirmed.current = 0;
    setStage('idle');
  }, [stale]);
  const busy = stage === 'checking' || stage === 'importing';

  const pick = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) void load(file);
  };
  // A file dropped on the drop area goes the same way as one picked (one file; a second one is ignored).
  const [dragging, setDragging] = useState(false);
  const onDrag = (event: DragEvent<HTMLDivElement>) => {
    if (busy || !event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    setDragging(event.type !== 'dragleave');
  };
  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files[0];
    if (file && !busy) void load(file);
  };

  const load = async (file: File) => {
    if (!current) return;
    setFileError(null);
    setFailure(null);
    setResult(null);
    setLoaded(null);
    setFiles(null);
    uploads.reset();
    boardOf.current = null;
    confirmed.current = 0;
    // A Premium ZIP may be far bigger (its files); its JSON is held to the same cap in `boardFromZip`.
    if (!isZip(file) && file.size > IMPORT_LIMITS.fileBytes) {
      setFileError(t('importExport.file.tooBig'));
      setStage('idle');
      return;
    }
    setStage('checking');
    let json: unknown;
    let zipFiles: ZipIndex | null = null;
    try {
      let text: string;
      if (isZip(file)) {
        const found = await boardFromZip(file);
        text = found.text;
        zipFiles = found.files;
      } else text = await file.text();
      // Only what the import reads is kept: a big export's actions, plugin data and the like go at once.
      json = slimTrelloExport(JSON.parse(text));
    } catch (error) {
      setFileError(error instanceof ZipRefused ? t(error.key) : t(error instanceof SyntaxError ? 'importExport.file.notJson' : 'importExport.file.unreadable'));
      setStage('idle');
      return;
    }
    const parsed = parseTrelloExport(json);
    if (!parsed.ok) {
      setFileError(t(parsed.error === 'empty' ? 'importExport.file.empty' : 'importExport.file.notTrello'));
      setStage('idle');
      return;
    }
    try {
      const s = parsed.summary;
      const dry = await call<DryRun>('POST', `/workspaces/${current.id}/import/trello/dry-run`, {
        lanes: s.lanes,
        labels: s.labels,
        cards: s.cards,
        maxLaneCards: s.maxLaneCards,
        checklists: s.checklists,
        comments: s.comments,
      });
      const fileRefs = trelloFileRefs(json, new Set(parsed.plan.cards.map(c => c.ext)));
      json = null;
      // The Premium ZIP's own files are matched at once, as if picked under "Attachment files".
      if (zipFiles && fileRefs.length) setFiles(await planFiles(current.id, zipFiles, fileRefs));
      setLoaded({workspaceId: current.id, fileName: file.name, plan: parsed.plan, summary: s, warnings: parsed.warnings, splits: parsed.splits, dry, importId: newImportId(), fileRefs});
      setStage('ready');
    } catch (error) {
      setFileError(errorMessage(error));
      setStage('idle');
    }
  };

  /** One request, tried again on a network error or a 5xx (idempotent: the same body is safe to send twice). */
  const send = async <T,>(path: string, body: unknown): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await call<T>('POST', path, body);
      } catch (error) {
        const transient = error instanceof ApiError && (error.status === 0 || error.status >= 500);
        if (!transient || attempt >= RETRIES) throw error;
        await new Promise(resolve => setTimeout(resolve, 800 * (attempt + 1)));
      }
    }
  };

  const run = async () => {
    if (!loaded || !current || stage === 'importing' || !dryRunMatches(loaded, current.id)) return;
    const {plan, importId} = loaded;
    // A matched file replaces the link Trello would otherwise get (the link needs a Trello sign-in).
    const chunks = chunkCards(dropReplacedLinks(plan.cards, files?.match.matched ?? []));
    setStage('importing');
    setFailure(null);
    setProgress(p => ({done: p.done, total: plan.cards.length, starting: boardOf.current === null}));
    try {
      if (!boardOf.current) {
        const started = await send<{board: {id: number}; lanes: Record<string, number>}>(`/workspaces/${current.id}/import/trello/start`, {
          importId,
          name: plan.board.name,
          lanes: plan.lanes,
          labels: plan.labels,
          totalCards: plan.cards.length,
        });
        boardOf.current = {id: started.board.id, lanes: started.lanes};
        confirmed.current = 0;
      }
      const boardId = boardOf.current.id;
      // A retry goes on after the last chunk the server confirmed. The one that failed is sent again: if it did land
      // before the failure, the server answers "skipped" for its cards (idempotent under importId).
      const from = Math.min(confirmed.current, chunks.length);
      let done = chunks.slice(0, from).reduce((n, chunk) => n + chunk.length, 0);
      setProgress({done, total: plan.cards.length, starting: false});
      for (let i = from; i < chunks.length; i++) {
        const chunk = chunks[i]!;
        await send(`/boards/${boardId}/import/trello/cards`, {importId, cards: chunk});
        confirmed.current = i + 1;
        done += chunk.length;
        setProgress({done, total: plan.cards.length, starting: false});
      }
      if (files?.match.matched.length) await uploads.run(boardId, importId, files);
      setResult({boardId, cards: plan.cards.length});
      setStage('done');
      void queryClient.invalidateQueries({queryKey: ['boards']});
      toast.success(t('importExport.done.toast', {count: plan.cards.length}));
    } catch (error) {
      cooldown.note(error);
      setFailure(errorMessage(error));
      setStage('failed');
    }
  };

  const rows: Row[] = loaded
    ? [
        {key: 'lanes', label: t('importExport.preview.lanes'), count: loaded.summary.lanes},
        {key: 'cards', label: t('importExport.preview.cards'), count: loaded.summary.cards},
        {key: 'labels', label: t('importExport.preview.labels'), count: loaded.summary.labels},
        {key: 'checklists', label: t('importExport.preview.checklists'), count: loaded.summary.checklists},
        {key: 'items', label: t('importExport.preview.checklistItems'), count: loaded.summary.checklistItems},
        {key: 'comments', label: t('importExport.preview.comments'), count: loaded.summary.comments},
        {key: 'uploads', label: t('importExport.preview.uploads'), count: loaded.summary.uploads},
        {key: 'links', label: t('importExport.preview.links'), count: Math.max(0, loaded.summary.links - loaded.summary.uploads)},
      ]
    : [];

  // With a ZIP, the matched Trello files are copied: only the uploads still unmatched stay links.
  const shownWarnings = loaded ? warningsWithZip(loaded.warnings, files?.match.matched.length ?? null) : [];

  const idle = stage === 'idle' || stage === 'checking';
  return (
    <SettingsPage title={t('importExport.title')} description={t('importExport.description')}>
      {pending ? (
        <LoadingBlock rows={3} />
      ) : !current ? (
        <EmptyState icon="layers" title={t('importExport.noWorkspace')} />
      ) : !canImport ? (
        <Notice tone="info">{t('importExport.viewerOnly')}</Notice>
      ) : (
        <SettingsSection title={t('importExport.card.title')} description={t('importExport.card.short')}>
          {/* Always mounted: "Choose another file" opens it after the drop area has gone. */}
          <input
            ref={input}
            id="f-trello-file"
            className="visually-hidden"
            type="file"
            accept="application/json,.json,application/zip,.zip"
            disabled={busy}
            aria-label={t('importExport.file.label')}
            aria-invalid={fileError ? true : undefined}
            aria-describedby={fileError ? 'f-trello-file-error' : 'f-trello-file-hint'}
            onChange={pick}
          />
          {idle && (
            <div className="lf-io-import">
              <div className="lf-io-steps">
                <p className="lf-set-row-label">{t('importExport.steps.title')}</p>
                <ol>
                  <li>{t('importExport.steps.one')}</li>
                  <li>{t('importExport.steps.two')}</li>
                  <li>{t('importExport.steps.three')}</li>
                </ol>
              </div>
              <div className="lf-io-drop" data-dragging={dragging || undefined} data-invalid={fileError ? '' : undefined} onDragEnter={onDrag} onDragOver={onDrag} onDragLeave={onDrag} onDrop={onDrop}>
                <span className="lf-io-drop-icon" aria-hidden="true">
                  {stage === 'checking' ? <span className="spinner" /> : <Icon name="file" size={20} />}
                </span>
                <p className="lf-io-drop-title" aria-live="polite">{stage === 'checking' ? t('importExport.file.checking') : t('importExport.drop.title')}</p>
                <label htmlFor="f-trello-file" className={`${buttonClass({variant: 'secondary', size: 'sm'})} lf-io-drop-choose`} aria-hidden="true" data-disabled={busy || undefined}>
                  <Icon name="paperclip" size={16} />
                  {t('importExport.drop.choose')}
                </label>
                <p id="f-trello-file-hint" className="lf-io-drop-hint">
                  {t('importExport.file.hint')} {t('importExport.file.zipHint')}
                </p>
                {fileError && (
                  <p id="f-trello-file-error" className="field-error" role="alert">
                    {fileError}
                  </p>
                )}
              </div>
            </div>
          )}
          <div className="lf-set-pad lf-io-flow" hidden={idle}>
            {loaded && stage !== 'done' && (
              <>
                <h3>{t('importExport.preview.title')}</h3>
                <p>{t('importExport.preview.board', {name: loaded.summary.boardName})}</p>
                <DataTable<Row>
                  caption={t('importExport.preview.caption')}
                  rowKey={r => r.key}
                  rows={rows}
                  columns={[
                    {key: 'label', header: t('importExport.preview.item'), cell: r => r.label},
                    {key: 'count', header: t('importExport.preview.count'), cell: r => r.count, align: 'end', width: 'shrink'},
                  ]}
                />
                {loaded.dry.problems.map(p => (
                  <Notice key={p.code} tone="danger">
                    {t(`importExport.problem.${p.code}` as MessageKey, {limit: p.limit ?? 0, value: p.value ?? 0})}
                  </Notice>
                ))}
                {loaded.splits.length > 0 && (
                  <Notice tone="info" title={t('importExport.split.title')}>
                    <p>{t('importExport.split.body')}</p>
                    <ul className="lf-io-splits">
                      {loaded.splits.map((sp, i) => (
                        <li key={`${sp.name}-${i}`}>{t('importExport.split.item', {name: sp.name, cards: sp.cards, parts: sp.parts})}</li>
                      ))}
                    </ul>
                  </Notice>
                )}
                {shownWarnings.length > 0 && (
                  <Notice tone="warning" title={t('importExport.warnings.title')}>
                    <ul>
                      {shownWarnings.map(w => (
                        <li key={w.code}>{t(`importExport.warn.${w.code}`, {count: w.count})}</li>
                      ))}
                    </ul>
                  </Notice>
                )}
                {loaded.summary.comments > 0 && <p className="muted">{t('importExport.comments.note')}</p>}
                {loaded.fileRefs.length > 0 && (
                  <AttachmentZipField id="f-trello-zip" workspaceId={current.id} refs={loaded.fileRefs} value={files} onChange={setFiles} disabled={stage === 'importing' || boardOf.current !== null} />
                )}
              </>
            )}

            {stage === 'importing' && (
              <div role="status" aria-live="polite">
                <ProgressBar label={t('importExport.progress.label')} value={progress.done} max={Math.max(1, progress.total)} />
                <p className="muted">
                  {progress.starting ? t('importExport.progress.starting') : t('importExport.progress.text', {done: progress.done, total: progress.total})}
                </p>
              </div>
            )}

            {(stage === 'importing' || stage === 'done' || stage === 'failed') && <FilesProgress progress={uploads.progress} />}

            {stage === 'failed' && failure && (
              <p className="field-error" role="alert">
                {t('importExport.failed', {message: failure})}
              </p>
            )}

            {stage === 'done' && result && (
              <Notice tone="success" title={t('importExport.done.title')}>
                <p>{t('importExport.done.body', {count: result.cards})}</p>
                <Link to="/b/$boardId" params={{boardId: String(result.boardId)}}>
                  {t('importExport.done.open')}
                </Link>
              </Notice>
            )}

            <div className="lf-form-actions">
              {(stage === 'ready' || stage === 'importing' || stage === 'failed') && loaded && (
                <Button
                  variant="primary"
                  pending={stage === 'importing'}
                  pendingLabel={t('importExport.button.importing')}
                  disabled={!loaded.dry.canImport || !dryRunMatches(loaded, current.id) || cooldown.blocked}
                  onClick={() => void run()}>
                  {stage === 'failed' ? t('importExport.button.retry') : t('importExport.button.import')}
                </Button>
              )}
              {(stage === 'ready' || stage === 'failed' || stage === 'done') && (
                <Button type="button" variant="secondary" disabled={busy} onClick={() => input.current?.click()}>
                  {t('importExport.button.choose')}
                </Button>
              )}
            </div>
          </div>
        </SettingsSection>
      )}
      {current && canImport && <ImportCards workspaceId={current.id} />}
      {current && (current.role === 'owner' || current.role === 'admin') && <WorkspaceExport workspaceId={current.id} workspaceName={current.name} />}
      {current && (
        <SettingsSection title={t('importExport.export.title')}>
          <SettingsRow label={t('importExport.export.rowTitle')} description={t('importExport.export.body')}>
            <Link to="/boards" className="lf-ws-link">
              {t('boards.all')}
              <Icon name="chevron-right" size={14} />
            </Link>
          </SettingsRow>
        </SettingsSection>
      )}
    </SettingsPage>
  );
}
