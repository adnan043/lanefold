import {useRef, useState, type ChangeEvent} from 'react';

import {useI18n, useT, type MessageKey} from '../../i18n';
import {FILE_IMPORT_LIMITS, matchFiles, type FileRef, type MatchResult} from '../../lib/import-files';
import {safeFileName} from '../../lib/zip-paths';
import {ZipBomb, type Skipped} from '../../lib/zip-read';
import {putFile} from '../../platform/files-browser';
import {Button, Field, ProgressBar} from '../../portal/ui';
import {ApiError, call} from '../api';
import {bytesLabel} from '../cards/parts';
import {readEntry, readZipIndex, ZipDamaged, type ZipIndex} from './zip-browser';

/**
 * Attachment files in an import (roadmap item 20, docs/product/features/import-export-files.md): the optional
 * "Attachment files (ZIP)" field next to a Trello or Jira export, the matched / skipped summary, and the uploads that
 * run after the cards are in. The ZIP is read IN THE BROWSER (src/app/settings/zip-browser.ts); each file goes through
 * the normal attachment path: `POST /boards/:id/import/files` (the server's own rules), a PUT straight to storage
 * (`putFile`), then `POST /attachments/:id/complete`. Three at a time; a retry sends only what is not done, and the
 * server answers `done` for a file already attached (its key), so nothing is attached twice.
 */

export type FilesPlan = {zip: ZipIndex; match: MatchResult; skipped: Skipped[]; maxFileBytes: number};

/** A ZIP the reader refused, with the reason's message key. */
export class ZipRefused extends Error {
  constructor(readonly key: MessageKey) {
    super(key);
  }
}

export async function openZip(file: File): Promise<ZipIndex> {
  const read = await readZipIndex(file).catch(() => ({ok: false as const, refused: 'not_zip' as const}));
  if (!read.ok) throw new ZipRefused(`zipImport.refused.${read.refused}` as MessageKey);
  return read.index;
}

/** Matches the ZIP's files to the cards, asks the server whether they fit (plan file size, storage left), matches again. */
export async function planFiles(workspaceId: number, zip: ZipIndex, refs: readonly FileRef[]): Promise<FilesPlan> {
  const first = matchFiles(zip.files, refs, Number.MAX_SAFE_INTEGER);
  if (!first.matched.length) return {zip, match: first, skipped: [...zip.skipped, ...first.skipped], maxFileBytes: 0};
  const res = await call<{maxFileBytes: number}>('POST', `/workspaces/${workspaceId}/import/files/check`, {files: first.matched.length, bytes: first.bytes});
  const match = matchFiles(zip.files, refs, res.maxFileBytes);
  return {zip, match, skipped: [...zip.skipped, ...match.skipped], maxFileBytes: res.maxFileBytes};
}

/** What was left out and why: a closed list, the first 100 shown. */
export function SkippedList({items, title}: {items: readonly Skipped[]; title: string}) {
  const t = useT();
  const shown = items.slice(0, 100);
  return (
    <details className="lf-io-skipped">
      <summary>{title}</summary>
      <ul>
        {shown.map((s, i) => (
          <li key={`${s.path}-${i}`}>
            <span className="lf-io-skipped-path">{s.path}</span> {t(`filesSkip.${s.reason}` as MessageKey)}
          </li>
        ))}
      </ul>
      {items.length > shown.length && <p className="muted">{t('filesSkip.more', {count: items.length - shown.length})}</p>}
    </details>
  );
}

/** What the plan will attach, in words. */
export function FilesSummary({plan}: {plan: FilesPlan}) {
  const t = useT();
  const {formatNumber} = useI18n();
  const by = plan.match.by;
  const tooBig = plan.skipped.filter(s => s.reason === 'too_large').length;
  return (
    <>
      <p>{t('zipImport.summary', {files: formatNumber(plan.match.matched.length), size: bytesLabel(plan.match.bytes, formatNumber)})}</p>
      {by.id + by.folder + by.size > 0 && (
        <p className="muted">{t('zipImport.by', {id: formatNumber(by.id), folder: formatNumber(by.folder), size: formatNumber(by.size), name: formatNumber(by.name)})}</p>
      )}
      {tooBig > 0 && <p className="muted">{t('zipImport.tooBigCount', {count: formatNumber(tooBig)})}</p>}
      {plan.match.ambiguous.length > 0 && (
        <ul className="lf-io-ambiguous">
          {plan.match.ambiguous.slice(0, 20).map(a => (
            <li key={a.name}>{t('zipImport.ambiguousName', {count: formatNumber(a.files), name: a.name})}</li>
          ))}
        </ul>
      )}
      {plan.skipped.length > 0 && <SkippedList items={plan.skipped} title={t('zipImport.skippedTitle', {count: plan.skipped.length})} />}
    </>
  );
}

/**
 * The optional "Attachment files (ZIP)" field. `refs`: the attachments the export file names (Trello or Jira). The
 * chosen ZIP is matched and checked at once; the parent keeps the plan and runs the uploads after the cards.
 */
export function AttachmentZipField({id, workspaceId, refs, value, onChange, disabled}: {id: string; workspaceId: number; refs: readonly FileRef[]; value: FilesPlan | null; onChange: (plan: FilesPlan | null) => void; disabled?: boolean}) {
  const t = useT();
  const {errorMessage} = useI18n();
  const input = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The input keeps its file (clearing it made the browser say "No file chosen" next to a ZIP in use); it is cleared
  // on an error and on "Remove the ZIP".
  const clear = () => {
    if (input.current) input.current.value = '';
  };
  const pick = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setError(null);
    setReading(true);
    try {
      const zip = await openZip(file);
      onChange(await planFiles(workspaceId, zip, refs));
    } catch (e) {
      onChange(null);
      clear();
      setError(e instanceof ZipRefused ? t(e.key) : errorMessage(e));
    } finally {
      setReading(false);
    }
  };

  return (
    <div className="lf-io-files">
      <Field id={id} label={t('zipImport.field')} optional hint={t('zipImport.hint', {files: FILE_IMPORT_LIMITS.files.toLocaleString(), size: '5 GB'})} error={error ?? undefined}>
        <input ref={input} type="file" accept=".zip,application/zip" disabled={disabled || reading} onChange={event => void pick(event)} />
      </Field>
      {reading && (
        <p className="muted" role="status">
          <span className="spinner" aria-hidden="true" /> {t('zipImport.reading')}
        </p>
      )}
      {value && !reading && (
        <>
          <p className="muted">{t('zipImport.chosen', {name: value.zip.file.name})}</p>
          <FilesSummary plan={value} />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={disabled}
            onClick={() => {
              clear();
              onChange(null);
            }}>
            {t('zipImport.remove')}
          </Button>
        </>
      )}
    </div>
  );
}

type UploadGrant = Parameters<typeof putFile>[0];
type Progress = {done: number; total: number; failed: Skipped[]; running: boolean};

const RETRIES = 2;
const transient = (e: unknown) => e instanceof ApiError && (e.status === 0 || e.status === 429 || e.status >= 500) && e.code !== 'storage_full';

function reasonOf(e: unknown): Skipped['reason'] {
  if (e instanceof ZipBomb || e instanceof ZipDamaged) return 'damaged';
  if (e instanceof ApiError) {
    if (e.code === 'limit_reached') return 'card_full';
    if (e.code === 'file_too_large' || e.code === 'E_FILE_TOO_LARGE') return 'too_large';
    if (e.code === 'E_FILE_TYPE' || e.code === 'E_FILE_TYPE_MISMATCH' || e.status === 422) return 'type';
    if (e.code === 'not_found') return 'gone';
  }
  return 'failed';
}

/**
 * Runs the uploads of a plan into the board an import made. `run` may be called again (Retry): files done in this
 * session are not sent again, and the server answers `done` for any it already holds.
 */
export function useFileUploads() {
  const [progress, setProgress] = useState<Progress>({done: 0, total: 0, failed: [], running: false});
  const doneKeys = useRef(new Set<string>());

  const one = async (boardId: number, importId: string, plan: FilesPlan, m: FilesPlan['match']['matched'][number]) => {
    const blob = await readEntry(plan.zip.file, m.file, m.type, undefined, plan.maxFileBytes);
    const name = m.file.name.length > 200 ? safeFileName(m.file.name, 200) : m.file.name;
    for (let attempt = 0; ; attempt++) {
      try {
        const grant = await call<{attachmentId: number; upload?: UploadGrant; done?: true}>('POST', `/boards/${boardId}/import/files`, {
          importId,
          ext: m.ext,
          key: m.key,
          name,
          contentType: m.type,
          size: m.file.size,
        });
        if (grant.done || !grant.upload) return;
        const put = await putFile(grant.upload, blob);
        if (!put.ok) {
          void call('DELETE', `/attachments/${grant.attachmentId}`).catch(() => undefined); // best effort: drop the unfinished row
          throw new ApiError(put.message, put.status === 403 ? 422 : put.status, put.code);
        }
        await call('POST', `/attachments/${grant.attachmentId}/complete`);
        return;
      } catch (e) {
        if (!transient(e) || attempt >= RETRIES) throw e;
        await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)));
      }
    }
  };

  const run = async (boardId: number, importId: string, plan: FilesPlan): Promise<Skipped[]> => {
    const todo = plan.match.matched.filter(m => !doneKeys.current.has(m.key));
    const total = plan.match.matched.length;
    const failed: Skipped[] = [];
    let done = total - todo.length;
    setProgress({done, total, failed, running: true});
    let next = 0;
    const worker = async () => {
      while (next < todo.length) {
        const m = todo[next++]!;
        try {
          await one(boardId, importId, plan, m);
          doneKeys.current.add(m.key);
        } catch (e) {
          failed.push({path: m.file.path, reason: reasonOf(e)});
        }
        done++;
        setProgress({done, total, failed: [...failed], running: true});
      }
    };
    await Promise.all(Array.from({length: Math.min(FILE_IMPORT_LIMITS.parallel, Math.max(1, todo.length))}, worker));
    setProgress({done, total, failed, running: false});
    return failed;
  };

  const reset = () => {
    doneKeys.current = new Set();
    setProgress({done: 0, total: 0, failed: [], running: false});
  };
  return {progress, run, reset};
}

/** The uploads' progress bar and, at the end, what could not be attached. */
export function FilesProgress({progress}: {progress: Progress}) {
  const t = useT();
  if (!progress.total) return null;
  return (
    <div role="status" aria-live="polite">
      {progress.running && <ProgressBar label={t('zipImport.progressLabel')} value={progress.done} max={Math.max(1, progress.total)} />}
      <p className="muted">{t('zipImport.progress', {done: progress.done, total: progress.total})}</p>
      {!progress.running && progress.failed.length > 0 && <SkippedList items={progress.failed} title={t('zipImport.failedTitle', {count: progress.failed.length})} />}
    </div>
  );
}
