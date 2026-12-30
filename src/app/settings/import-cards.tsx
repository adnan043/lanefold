import {useInfiniteQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent} from 'react';

import {useI18n, useT, type MessageKey} from '../../i18n';
import {
  CARD_IMPORT_LIMITS,
  chunkGenCards,
  CSV_FIELDS,
  guessMapping,
  isJiraHeader,
  laneCards,
  planFromCsv,
  planFromJira,
  type CsvField,
  type CsvMapping,
  type GenParseResult,
  type ImportSource,
  type Unread,
} from '../../lib/card-import';
import {parseCsv} from '../../lib/csv';
import {jiraFileRefs} from '../../lib/import-files';
import {planFromLanefold, readWorkspace, WORKSPACE_JSON_MAX, WORKSPACE_JSON_PATH, type Workspace} from '../../lib/lanefold-import';
import {AttachmentZipField, FilesProgress, FilesSummary, openZip, planFiles, useFileUploads, ZipRefused, type FilesPlan} from './import-files';
import {readEntry, type ZipIndex} from './zip-browser';
import {Button, buttonClass, DataTable, Field, Icon, Notice, ProgressBar, Select, useToast} from '../../portal/ui';
import {ApiError, call} from '../api';
import {Link} from '../nav';
import {boardsQuery} from '../queries';
import {useWriteCooldown} from '../write-cooldown';
import {SettingsSection} from './parts';

type DryRun = {
  canImport: boolean;
  problems: {code: string; limit?: number; value?: number}[];
  people: {total: number; matched: number; ambiguous: number; unmatched: number};
};
type Parsed = Extract<GenParseResult, {ok: true}>;
/** `ws` and `zip`: a Lanefold "Download with files" ZIP (item 20), imported one board at a time. */
type Loaded = {fileName: string; source: ImportSource; rows: string[][]; unread: Unread; ws?: Workspace; zip?: ZipIndex};
type Checked = {parsed: Parsed; dry: DryRun; importId: string; boardId: number | null; name: string; workspaceId: number; files: FilesPlan | null};
type Stage = 'idle' | 'reading' | 'setup' | 'checking' | 'ready' | 'importing' | 'failed' | 'done';
type Row = {key: string; label: string; count: number};

const RETRIES = 2;
const NEW_BOARD = '';

/**
 * Settings › Import and export › "Import from a CSV or Jira file" (roadmap item 18, docs/product/features/import-export.md).
 * The file is read IN THE BROWSER (`parseCsv`, then `planFromCsv` with the column mapping or `planFromJira`), the server
 * answers a dry run (caps, rights, how many people names match: counts only), then the board's lists and labels are
 * made and the cards go in small chunks. Every request is idempotent under one `importId`, so Retry never duplicates.
 * People are sent by NAME only; anything that looks like an email address is dropped before it leaves the browser.
 */
export function ImportCards({workspaceId}: {workspaceId: number}) {
  const t = useT();
  const {errorMessage, formatNumber} = useI18n();
  const toast = useToast();
  const queryClient = useQueryClient();
  const cooldown = useWriteCooldown();
  const input = useRef<HTMLInputElement>(null);
  const [stage, setStage] = useState<Stage>('idle');
  const [fileError, setFileError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [mapping, setMapping] = useState<CsvMapping | null>(null);
  const [target, setTarget] = useState<string>(NEW_BOARD);
  const [boardName, setBoardName] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [titleError, setTitleError] = useState<string | null>(null);
  const [checked, setChecked] = useState<Checked | null>(null);
  const [progress, setProgress] = useState({done: 0, total: 0, starting: false});
  const [failure, setFailure] = useState<string | null>(null);
  const [result, setResult] = useState<{boardId: number; cards: number} | null>(null);
  const [dragging, setDragging] = useState(false);
  // Item 20: the board of a Lanefold ZIP to import, the optional ZIP of attachment files next to a Jira CSV, and the uploads.
  const [lanefoldBoard, setLanefoldBoard] = useState<string>('');
  const [jiraFiles, setJiraFiles] = useState<FilesPlan | null>(null);
  const uploads = useFileUploads();
  const boardOf = useRef<number | null>(null);
  const confirmed = useRef(0);
  const nameRef = useRef<HTMLInputElement>(null);

  const boards = useInfiniteQuery({...boardsQuery(workspaceId), enabled: stage === 'setup' || stage === 'checking' || stage === 'ready'});
  const writable = (boards.data?.pages ?? []).flatMap(p => p.items).filter(b => b.canCopy !== false);

  // Another workspace: start over (the dry run and the target belong to the workspace they were made for).
  useEffect(() => {
    if (stage === 'importing') return;
    setLoaded(null);
    setChecked(null);
    setResult(null);
    setFailure(null);
    setTarget(NEW_BOARD);
    boardOf.current = null;
    confirmed.current = 0;
    setStage('idle');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId]);

  const busy = stage === 'reading' || stage === 'checking' || stage === 'importing';

  const reset = () => {
    setFileError(null);
    setNameError(null);
    setTitleError(null);
    setFailure(null);
    setResult(null);
    setChecked(null);
    setJiraFiles(null);
    uploads.reset();
    boardOf.current = null;
    confirmed.current = 0;
  };

  /** A Lanefold "Download with files" ZIP: its workspace.json lists the boards; one is imported at a time. */
  const loadZip = async (file: File) => {
    setStage('reading');
    try {
      const zip = await openZip(file);
      const entry = zip.files.find(f => f.path === WORKSPACE_JSON_PATH);
      if (!entry) throw new ZipRefused('zipImport.notLanefold');
      if (entry.size > WORKSPACE_JSON_MAX) throw new ZipRefused('zipImport.jsonTooBig');
      const text = await (await readEntry(file, entry, 'application/json')).text();
      let ws: Workspace | null = null;
      try {
        ws = readWorkspace(JSON.parse(text) as unknown);
      } catch {
        ws = null;
      }
      if (!ws || ws.boards.length === 0) throw new ZipRefused('zipImport.notLanefold');
      const first = ws.boards.find(b => b.cards > 0) ?? ws.boards[0]!;
      setLoaded({fileName: file.name, source: 'lanefold', rows: [], unread: {rows: 0, cols: 0}, ws, zip});
      setMapping(null);
      setLanefoldBoard(String(first.id));
      setBoardName(first.name.slice(0, CARD_IMPORT_LIMITS.name));
      setTarget(NEW_BOARD);
      setStage('setup');
    } catch (error) {
      setFileError(error instanceof ZipRefused ? t(error.key) : errorMessage(error));
      setStage('idle');
    }
  };

  const load = async (file: File) => {
    reset();
    setLoaded(null);
    if (/\.zip$/i.test(file.name) || file.type === 'application/zip' || file.type === 'application/x-zip-compressed') {
      await loadZip(file);
      return;
    }
    if (file.size > CARD_IMPORT_LIMITS.fileBytes) {
      setFileError(t('cardImport.file.tooBig'));
      setStage('idle');
      return;
    }
    setStage('reading');
    let text: string;
    try {
      text = await file.text();
    } catch {
      setFileError(t('importExport.file.unreadable'));
      setStage('idle');
      return;
    }
    const {rows, cutRows, cutCols} = parseCsv(text, {maxRows: CARD_IMPORT_LIMITS.cards * 2 + 1, maxCols: CARD_IMPORT_LIMITS.columns});
    const header = rows[0] ?? [];
    if (rows.length < 2 || header.length === 0) {
      setFileError(t('cardImport.file.empty'));
      setStage('idle');
      return;
    }
    const source: ImportSource = isJiraHeader(header) ? 'jira' : 'csv';
    setLoaded({fileName: file.name, source, rows, unread: {rows: cutRows, cols: cutCols}});
    setMapping(source === 'csv' ? guessMapping(header) : null);
    setBoardName(file.name.replace(/\.[^.]+$/, '').slice(0, CARD_IMPORT_LIMITS.name) || t('cardImport.defaultName'));
    setTarget(NEW_BOARD);
    setStage('setup');
  };

  const pick = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) void load(file);
  };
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

  /** Builds the plan from the file and the choices, then asks the server for the dry run. */
  const check = async () => {
    if (!loaded || busy) return;
    const boardId = target === NEW_BOARD ? null : Number(target);
    const name = boardName.trim();
    // Every field is checked, each error under its own field; the first wrong one (in the form's order) gets the focus.
    const noTitle = loaded.source === 'csv' && mapping?.title == null;
    const noName = boardId === null && !name;
    setTitleError(noTitle ? t('cardImport.mapping.titleRequired') : null);
    setNameError(noName ? t('cardImport.target.nameRequired') : null);
    if (noTitle || noName) {
      if (noTitle) document.getElementById('f-map-title')?.focus();
      else nameRef.current?.focus();
      return;
    }
    setFileError(null);
    const lanefold = loaded.source === 'lanefold' && loaded.ws ? planFromLanefold(loaded.ws, Number(lanefoldBoard), name) : null;
    const parsed = lanefold ?? (loaded.source === 'jira' ? planFromJira(loaded.rows, name, loaded.unread) : planFromCsv(loaded.rows, mapping!, name, loaded.unread));
    if (!parsed.ok) {
      setFileError(t(parsed.error === 'no_title' ? 'cardImport.mapping.titleRequired' : 'cardImport.file.empty'));
      return;
    }
    setStage('checking');
    try {
      // The Lanefold ZIP's own files, found by the JSON's ZIP paths; a Jira CSV's, from the ZIP picked next to it.
      const files = lanefold && loaded.zip && lanefold.files?.length ? await planFiles(workspaceId, loaded.zip, lanefold.files) : loaded.source === 'jira' ? jiraFiles : null;
      const s = parsed.summary;
      const dry = await call<DryRun>('POST', `/workspaces/${workspaceId}/import/cards/dry-run`, {
        source: loaded.source,
        boardId,
        counts: {cards: s.cards, lanes: s.lanes, labels: s.labels, maxLaneCards: s.maxLaneCards, comments: s.comments, subCards: s.subCards},
        laneCards: laneCards(parsed.plan),
        labelNames: parsed.plan.labels.map(l => l.name),
        people: parsed.people,
      });
      setChecked({parsed, dry, importId: crypto.randomUUID(), boardId, name, workspaceId, files});
      setStage('ready');
    } catch (error) {
      setFileError(error instanceof ZipRefused ? t(error.key) : errorMessage(error));
      setStage('setup');
    }
  };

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
    if (!checked || !loaded || stage === 'importing' || checked.workspaceId !== workspaceId) return;
    const {parsed, importId} = checked;
    const plan = parsed.plan;
    const chunks = chunkGenCards(plan.cards);
    setStage('importing');
    setFailure(null);
    setProgress(p => ({done: p.done, total: plan.cards.length, starting: boardOf.current === null}));
    try {
      if (boardOf.current === null) {
        const started = await send<{board: {id: number}}>(`/workspaces/${workspaceId}/import/cards/start`, {
          importId,
          source: loaded.source,
          boardId: checked.boardId,
          name: checked.boardId === null ? checked.name : undefined,
          lanes: plan.lanes,
          labels: plan.labels,
          people: parsed.people,
          totalCards: plan.cards.length,
        });
        boardOf.current = started.board.id;
        confirmed.current = 0;
      }
      const boardId = boardOf.current;
      const from = Math.min(confirmed.current, chunks.length);
      let done = chunks.slice(0, from).reduce((n, chunk) => n + chunk.length, 0);
      setProgress({done, total: plan.cards.length, starting: false});
      for (let i = from; i < chunks.length; i++) {
        await send(`/boards/${boardId}/import/cards`, {importId, cards: chunks[i]});
        confirmed.current = i + 1;
        done += chunks[i]!.length;
        setProgress({done, total: plan.cards.length, starting: false});
      }
      if (checked.files?.match.matched.length) await uploads.run(boardId, importId, checked.files);
      setResult({boardId, cards: plan.cards.length});
      setStage('done');
      void queryClient.invalidateQueries({queryKey: ['boards']});
      toast.success(t('cardImport.done.toast', {count: plan.cards.length}));
    } catch (error) {
      cooldown.note(error);
      setFailure(errorMessage(error));
      setStage('failed');
    }
  };

  const header = loaded?.rows[0] ?? [];
  const columnOptions = [{value: '', label: t('cardImport.mapping.unused')}, ...header.map((h, i) => ({value: String(i), label: h.trim() || t('cardImport.mapping.column', {n: i + 1})}))];
  const setField = (field: CsvField, value: string) => {
    setMapping(m => (m ? {...m, [field]: value === '' ? null : Number(value)} : m));
    if (field === 'title') setTitleError(value === '' ? t('cardImport.mapping.titleRequired') : null);
  };

  const summary = checked?.parsed.summary;
  const rows: Row[] = summary
    ? [
        {key: 'cards', label: t('importExport.preview.cards'), count: summary.cards},
        {key: 'lanes', label: t('importExport.preview.lanes'), count: summary.lanes},
        {key: 'labels', label: t('importExport.preview.labels'), count: summary.labels},
        {key: 'subCards', label: t('cardImport.preview.subCards'), count: summary.subCards},
        {key: 'comments', label: t('importExport.preview.comments'), count: summary.comments},
        {key: 'matched', label: t('cardImport.preview.peopleMatched'), count: checked!.dry.people.matched},
        {key: 'unmatched', label: t('cardImport.preview.peopleUnmatched'), count: checked!.dry.people.unmatched},
        ...(checked!.files ? [{key: 'files', label: t('zipImport.preview.files'), count: checked!.files.match.matched.length}] : []),
      ]
    : [];
  // A Jira CSV's attachments, by file name, for the optional ZIP (the same card exts the plan gives).
  const jiraRefs = useMemo(() => {
    if (loaded?.source !== 'jira') return [];
    const plan = planFromJira(loaded.rows, 'x', loaded.unread);
    return plan.ok ? jiraFileRefs(loaded.rows, new Set(plan.plan.cards.map(c => c.ext))) : [];
  }, [loaded]);
  const lanefoldBoards = loaded?.ws?.boards ?? [];

  const idle = stage === 'idle' || stage === 'reading';
  const setup = stage === 'setup' || stage === 'checking';
  return (
    <SettingsSection title={t('cardImport.title')} description={t('cardImport.description')}>
      <input
        ref={input}
        id="f-card-import-file"
        className="visually-hidden"
        type="file"
        accept=".csv,text/csv,.zip,application/zip"
        disabled={busy}
        aria-label={t('cardImport.file.label')}
        aria-invalid={fileError && idle ? true : undefined}
        aria-describedby={fileError && idle ? 'f-card-import-error' : 'f-card-import-hint'}
        onChange={pick}
      />
      {idle && (
        <div className="lf-io-import">
          <div className="lf-io-steps">
            <p className="lf-set-row-label">{t('cardImport.steps.title')}</p>
            <ol>
              <li>{t('cardImport.steps.csv')}</li>
              <li>{t('cardImport.steps.jira')}</li>
              <li>{t('cardImport.steps.map')}</li>
              <li>{t('cardImport.steps.zip')}</li>
            </ol>
          </div>
          <div className="lf-io-drop" data-dragging={dragging || undefined} data-invalid={fileError ? '' : undefined} onDragEnter={onDrag} onDragOver={onDrag} onDragLeave={onDrag} onDrop={onDrop}>
            <span className="lf-io-drop-icon" aria-hidden="true">
              {stage === 'reading' ? <span className="spinner" /> : <Icon name="file" size={20} />}
            </span>
            <p className="lf-io-drop-title" aria-live="polite">{stage === 'reading' ? t('importExport.file.checking') : t('cardImport.drop.title')}</p>
            <label htmlFor="f-card-import-file" className={`${buttonClass({variant: 'secondary', size: 'sm'})} lf-io-drop-choose`} aria-hidden="true" data-disabled={busy || undefined}>
              <Icon name="paperclip" size={16} />
              {t('importExport.drop.choose')}
            </label>
            <p id="f-card-import-hint" className="lf-io-drop-hint">
              {t('cardImport.file.hint')} {t('zipImport.dropHint')}
            </p>
            {fileError && (
              <p id="f-card-import-error" className="field-error" role="alert">
                {fileError}
              </p>
            )}
          </div>
        </div>
      )}
      <div className="lf-set-pad lf-io-flow" hidden={idle}>
        {loaded && setup && (
          <form
            className="lf-form"
            noValidate
            onSubmit={event => {
              event.preventDefault();
              void check();
            }}>
            {loaded.source === 'lanefold' ? (
              <>
                <p>{t('zipImport.detected', {name: loaded.fileName, boards: formatNumber(lanefoldBoards.length)})}</p>
                {loaded.ws?.truncated && <p className="muted">{t('zipImport.truncated')}</p>}
                <Field id="f-import-lanefold-board" label={t('zipImport.board')} hint={t('zipImport.boardHint')}>
                  <Select
                    id="f-import-lanefold-board"
                    value={lanefoldBoard}
                    onChange={event => {
                      setLanefoldBoard(event.target.value);
                      const b = lanefoldBoards.find(x => String(x.id) === event.target.value);
                      if (b) setBoardName(b.name.slice(0, CARD_IMPORT_LIMITS.name));
                    }}
                    options={lanefoldBoards.map(b => ({value: String(b.id), label: t('zipImport.boardOption', {name: b.name, cards: formatNumber(b.cards), files: formatNumber(b.files)})}))}
                  />
                </Field>
                <p className="muted">{t('zipImport.notBrought')}</p>
              </>
            ) : (
              <p>{t(loaded.source === 'jira' ? 'cardImport.detected.jira' : 'cardImport.detected.csv', {name: loaded.fileName, rows: formatNumber(loaded.rows.length - 1 + loaded.unread.rows)})}</p>
            )}
            {loaded.source === 'jira' && jiraRefs.length > 0 && <AttachmentZipField id="f-jira-zip" workspaceId={workspaceId} refs={jiraRefs} value={jiraFiles} onChange={setJiraFiles} />}
            {loaded.source === 'csv' && mapping && (
              <fieldset className="lf-io-mapping">
                <legend>{t('cardImport.mapping.title')}</legend>
                {CSV_FIELDS.map(field => (
                  <Field key={field} id={`f-map-${field}`} label={t(`cardImport.field.${field}` as MessageKey)} optional={field !== 'title'} error={field === 'title' ? (titleError ?? undefined) : undefined}>
                    <Select value={mapping[field] === null ? '' : String(mapping[field])} onChange={event => setField(field, event.target.value)} options={columnOptions} />
                  </Field>
                ))}
                <p className="muted">{t('cardImport.mapping.peopleNote')}</p>
              </fieldset>
            )}
            <Field id="f-import-target" label={t('cardImport.target.label')}>
              <Select
                id="f-import-target"
                value={target}
                onChange={event => setTarget(event.target.value)}
                options={[{value: NEW_BOARD, label: t('cardImport.target.new')}, ...writable.map(b => ({value: String(b.id), label: b.name}))]}
              />
            </Field>
            {/* Boards come a page at a time: the rest is one press away, so any board can be the target. */}
            {boards.hasNextPage && (
              <Button type="button" variant="ghost" size="sm" pending={boards.isFetchingNextPage} pendingLabel={t('common.loading')} onClick={() => void boards.fetchNextPage()}>
                {t('boards.loadMore')}
              </Button>
            )}
            {boards.isError && (
              <p className="field-error" role="alert">
                {errorMessage(boards.error)}
              </p>
            )}
            {target === NEW_BOARD && (
              <Field id="f-import-name" label={t('cardImport.target.name')} error={nameError ?? undefined}>
                <input
                  ref={nameRef}
                  type="text"
                  maxLength={CARD_IMPORT_LIMITS.name}
                  value={boardName}
                  onChange={event => {
                    setBoardName(event.target.value);
                    if (event.target.value.trim()) setNameError(null);
                  }}
                />
              </Field>
            )}
            {fileError && (
              <p className="field-error" role="alert">
                {fileError}
              </p>
            )}
            <div className="lf-form-actions">
              <Button type="submit" variant="primary" pending={stage === 'checking'} pendingLabel={t('importExport.file.checking')}>
                {t('cardImport.button.check')}
              </Button>
              <Button type="button" variant="secondary" disabled={busy} onClick={() => input.current?.click()}>
                {t('importExport.button.choose')}
              </Button>
            </div>
          </form>
        )}

        {checked && !setup && stage !== 'done' && (
          <>
            <h3>{t('importExport.preview.title')}</h3>
            <p>{checked.boardId === null ? t('importExport.preview.board', {name: checked.name}) : t('cardImport.preview.into', {name: writable.find(b => b.id === checked.boardId)?.name ?? ''})}</p>
            <DataTable<Row>
              caption={t('cardImport.preview.caption')}
              rowKey={r => r.key}
              rows={rows}
              columns={[
                {key: 'label', header: t('importExport.preview.item'), cell: r => r.label},
                {key: 'count', header: t('importExport.preview.count'), cell: r => formatNumber(r.count), align: 'end', width: 'shrink'},
              ]}
            />
            {checked.dry.problems.map(p => (
              <Notice key={p.code} tone="danger">
                {t(`importExport.problem.${p.code}` as MessageKey, {limit: p.limit ?? 0, value: p.value ?? 0})}
              </Notice>
            ))}
            {checked.files && <FilesSummary plan={checked.files} />}
            {checked.parsed.warnings.filter(w => !(checked.files && w.code === 'attachments_skipped')).length > 0 && (
              <Notice tone="warning" title={t('importExport.warnings.title')}>
                <ul>
                  {checked.parsed.warnings.filter(w => !(checked.files && w.code === 'attachments_skipped')).map(w => (
                    <li key={w.code}>{t(`cardImport.warn.${w.code}` as MessageKey, {count: w.count})}</li>
                  ))}
                </ul>
              </Notice>
            )}
            {checked.dry.people.total > 0 && <p className="muted">{t('cardImport.people.note', {ambiguous: checked.dry.people.ambiguous})}</p>}
            {summary!.comments > 0 && <p className="muted">{t('importExport.comments.note')}</p>}
          </>
        )}

        {stage === 'importing' && (
          <div role="status" aria-live="polite">
            <ProgressBar label={t('importExport.progress.label')} value={progress.done} max={Math.max(1, progress.total)} />
            <p className="muted">{progress.starting ? t('cardImport.progress.starting') : t('importExport.progress.text', {done: progress.done, total: progress.total})}</p>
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
            <p>{t('cardImport.done.body', {count: result.cards})}</p>
            <Link to="/b/$boardId" params={{boardId: String(result.boardId)}}>
              {t('importExport.done.open')}
            </Link>
          </Notice>
        )}

        {!setup && (
          <div className="lf-form-actions">
            {(stage === 'ready' || stage === 'importing' || stage === 'failed') && checked && (
              <Button
                variant="primary"
                pending={stage === 'importing'}
                pendingLabel={t('importExport.button.importing')}
                disabled={!checked.dry.canImport || checked.workspaceId !== workspaceId || cooldown.blocked}
                onClick={() => void run()}>
                {stage === 'failed' ? t('importExport.button.retry') : t('cardImport.button.import')}
              </Button>
            )}
            {stage === 'ready' && (
              <Button type="button" variant="secondary" onClick={() => setStage('setup')}>
                {t('cardImport.button.back')}
              </Button>
            )}
            {(stage === 'ready' || stage === 'failed' || stage === 'done') && (
              <Button type="button" variant="secondary" disabled={busy} onClick={() => input.current?.click()}>
                {t('importExport.button.choose')}
              </Button>
            )}
          </div>
        )}
      </div>
    </SettingsSection>
  );
}
