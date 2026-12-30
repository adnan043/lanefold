import {useEffect, useRef, useState} from 'react';

import {useI18n, useT} from '../../i18n';
import {EXPORT_ZIP_LIMITS, exportLayout, skippedText, splitParts, zipName, type ExportFile, type ExportLayout} from '../../lib/export-zip';
import {safeFileBase} from '../../lib/export-format';
import {Button, Notice, ProgressBar} from '../../portal/ui';
import {ApiError, call, fetchStorageLink} from '../api';
import {bytesLabel} from '../cards/parts';
import {SkippedList} from './import-files';
import type {SkipReason} from '../../lib/zip-read';
import {canStreamToDisk, diskSink, memorySink, saveBlob, ZipWriter, type Sink} from './zip-browser';

type Stage = 'idle' | 'preparing' | 'ready' | 'running' | 'next' | 'done' | 'failed';
type Prepared = {json: Blob; layout: ExportLayout; parts: ExportFile[][]; stream: boolean; firstBytes: number};
type Skip = {path: string; reason: SkipReason};

/** Fresh enough to start a fetch (the server's file links last 10 minutes). */
const LINK_FRESH_MS = 8 * 60_000;

/**
 * Settings › Import and export › Export the workspace › "Download with files" (roadmap item 20,
 * docs/product/features/import-export-files.md). Under a READY export of the viewer's own: the browser reads that
 * export's JSON (one short link), makes a CSV per board, and fetches every file attachment through short links the
 * server checks one batch at a time, then writes ONE ZIP (STORED entries): straight to disk where the browser has a save
 * dialog (Chromium), otherwise in memory, in parts of at most 1 GB (3.5 GB on disk). Nothing here keeps a link: each is
 * asked for right before its fetch and dropped after.
 */
export function FilesDownload({workspaceId, exportId, workspaceName}: {workspaceId: number; exportId: number; workspaceName: string}) {
  const t = useT();
  const {errorMessage, formatNumber} = useI18n();
  const [stage, setStage] = useState<Stage>('idle');
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState({done: 0, total: 1});
  const [part, setPart] = useState(0);
  const [skipped, setSkipped] = useState<Skip[]>([]);
  const abort = useRef<AbortController | null>(null);
  const writer = useRef<ZipWriter | null>(null);
  const doneBytes = useRef(0);
  const skippedRef = useRef<Skip[]>([]);
  const links = useRef<Map<number, {url: string; at: number}>>(new Map());
  const base = `lanefold-${safeFileBase(workspaceName)}-${new Date().toISOString().slice(0, 10)}`;

  // Leaving the page (or another export) stops a download that is running.
  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => {
    setStage('idle');
    setPrepared(null);
  }, [exportId]);

  const size = (n: number) => bytesLabel(n, formatNumber);

  /** Reads the export's JSON through a short link and lays out the ZIP. */
  const prepare = async () => {
    setStage('preparing');
    setError(null);
    try {
      const {url} = await call<{url: string}>('GET', `/workspaces/${workspaceId}/export/${exportId}/link`);
      const res = await fetchStorageLink(url);
      if (!res.ok) throw new ApiError(t('filesDownload.error.json'), res.status, 'storage_error');
      const json = await res.blob();
      const layout = exportLayout(JSON.parse(await json.text()) as unknown);
      if (!layout) throw new ApiError(t('filesDownload.error.json'), 0, 'invalid');
      const stream = canStreamToDisk();
      const firstBytes = json.size + layout.csvs.reduce((n, c) => n + c.text.length * 3, 0);
      const parts = splitParts(layout.files, firstBytes, stream ? EXPORT_ZIP_LIMITS.streamPartBytes : EXPORT_ZIP_LIMITS.memoryPartBytes);
      setPrepared({json, layout, parts, stream, firstBytes});
      setStage('ready');
    } catch (e) {
      setError(errorMessage(e));
      setStage('failed');
    }
  };

  /** A link for `id`, asking for the next batch of up to 20 when it has none (or an old one). */
  const linkFor = async (id: number, order: readonly number[], fresh = false): Promise<string | null> => {
    const have = links.current.get(id);
    if (have && !fresh && Date.now() - have.at < LINK_FRESH_MS) return have.url;
    const at = order.indexOf(id);
    const batch = [id, ...order.slice(at + 1).filter(i => !links.current.has(i))].slice(0, EXPORT_ZIP_LIMITS.linkBatch);
    const res = await call<{links: {id: number; url: string}[]; missing: number[]}>('POST', `/workspaces/${workspaceId}/export/${exportId}/file-links`, {ids: batch});
    const now = Date.now();
    for (const l of res.links) links.current.set(l.id, {url: l.url, at: now});
    return links.current.get(id)?.url ?? null;
  };

  /** One file's bytes, or the reason it is skipped. A link that expired before the fetch started is asked once more. */
  const fetchFile = async (f: ExportFile, order: readonly number[], signal: AbortSignal): Promise<Blob | SkipReason> => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const url = await linkFor(f.id, order, attempt > 0);
      if (!url) return 'gone';
      const res = await fetchStorageLink(url, signal).catch(e => {
        if (signal.aborted) throw e;
        return null;
      });
      links.current.delete(f.id);
      if (res?.ok) return res.blob();
      if (!res || (res.status !== 403 && res.status !== 400)) return 'failed';
    }
    return 'expired';
  };

  const writePart = async (p: Prepared, index: number, sink: Sink, signal: AbortSignal) => {
    const zip = new ZipWriter(sink);
    writer.current = zip;
    if (index === 0) {
      await zip.add('workspace.json', p.json, signal);
      for (const csv of p.layout.csvs) await zip.add(csv.path, csv.text, signal);
      doneBytes.current += p.firstBytes;
      setProgress(pr => ({...pr, done: doneBytes.current}));
    }
    const files = p.parts[index]!;
    const order = files.map(f => f.id);
    let next = 0;
    const worker = async () => {
      while (next < files.length) {
        if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
        const f = files[next++]!;
        const got = await fetchFile(f, order, signal);
        if (typeof got === 'string') skippedRef.current.push({path: f.path, reason: got});
        else await zip.add(f.path, got, signal);
        doneBytes.current += f.size;
        setProgress(pr => ({...pr, done: doneBytes.current}));
      }
    };
    await Promise.all(Array.from({length: Math.min(EXPORT_ZIP_LIMITS.parallel, Math.max(1, files.length))}, worker));
    if (index === p.parts.length - 1 && skippedRef.current.length) await zip.add('files-skipped.txt', skippedText(skippedRef.current), signal);
    await zip.end();
    writer.current = null;
  };

  /** Part `index`: on disk, the save dialog opens first (this runs right after a click); in memory, it downloads. */
  const runPart = async (p: Prepared, index: number) => {
    const name = zipName(base, index + 1, p.parts.length);
    const controller = new AbortController();
    abort.current = controller;
    setError(null);
    try {
      let sink: Sink;
      let memory: ReturnType<typeof memorySink> | null = null;
      if (p.stream) {
        const disk = await diskSink(name);
        if (!disk) {
          setStage(index === 0 ? 'ready' : 'next');
          return;
        }
        sink = disk;
      } else {
        memory = memorySink();
        sink = memory;
      }
      setStage('running');
      setPart(index);
      await writePart(p, index, sink, controller.signal);
      if (memory) saveBlob(memory.blob(), name);
      setSkipped([...skippedRef.current]);
      if (index + 1 < p.parts.length) {
        setPart(index + 1);
        if (p.stream) setStage('next');
        else await runPart(p, index + 1);
      } else setStage('done');
    } catch (e) {
      await writer.current?.abort();
      writer.current = null;
      setSkipped([...skippedRef.current]);
      if (controller.signal.aborted) {
        setStage('ready');
        return;
      }
      setError(errorMessage(e));
      setStage('failed');
    }
  };

  const start = () => {
    if (!prepared) return;
    doneBytes.current = 0;
    skippedRef.current = [];
    links.current.clear();
    setSkipped([]);
    setProgress({done: 0, total: Math.max(1, prepared.firstBytes + prepared.layout.bytes)});
    void runPart(prepared, 0);
  };

  const layout = prepared?.layout;
  const legacyOnly = !!layout && layout.legacy > 0 && layout.files.length === 0;
  return (
    <div className="lf-io-files" aria-live="polite">
      <p className="lf-set-row-label">{t('filesDownload.title')}</p>
      <p className="muted">{t('filesDownload.body')}</p>
      {stage === 'idle' && (
        <Button variant="secondary" size="sm" icon="download" onClick={() => void prepare()}>
          {t('filesDownload.prepare')}
        </Button>
      )}
      {stage === 'preparing' && (
        <Button variant="secondary" size="sm" pending pendingLabel={t('filesDownload.preparing')}>
          {t('filesDownload.prepare')}
        </Button>
      )}
      {prepared && layout && (stage === 'ready' || stage === 'running' || stage === 'next' || stage === 'done') && (
        <>
          <p>
            {t('filesDownload.summary', {files: formatNumber(layout.files.length), size: size(layout.bytes), boards: formatNumber(layout.csvs.length)})}
            {prepared.parts.length > 1 && ` ${t('filesDownload.parts', {parts: prepared.parts.length})}`}
          </p>
          {layout.truncated && <p className="muted">{t('filesDownload.truncated')}</p>}
          {legacyOnly && <Notice tone="info">{t('filesDownload.legacy')}</Notice>}
          {!prepared.stream && <p className="muted">{t('filesDownload.memory')}</p>}
        </>
      )}
      {stage === 'ready' && (
        <div className="lf-form-actions">
          <Button size="sm" icon="download" disabled={legacyOnly} onClick={start}>
            {t('filesDownload.start')}
          </Button>
        </div>
      )}
      {(stage === 'running' || stage === 'next') && prepared && (
        <div role="status">
          <ProgressBar label={t('filesDownload.progressLabel')} value={progress.done} max={progress.total} />
          <p className="muted">
            {t('filesDownload.progress', {done: size(progress.done), total: size(progress.total)})}
            {prepared.parts.length > 1 && ` ${t('filesDownload.partOf', {part: part + 1, parts: prepared.parts.length})}`}
          </p>
          <div className="lf-form-actions">
            {stage === 'next' && (
              <Button size="sm" icon="download" onClick={() => void runPart(prepared, part)}>
                {t('filesDownload.savePart', {part: part + 1})}
              </Button>
            )}
            <Button variant="secondary" size="sm" onClick={() => (stage === 'next' ? setStage('ready') : abort.current?.abort())}>
              {t('common.cancel')}
            </Button>
          </div>
        </div>
      )}
      {stage === 'done' && prepared && (
        <Notice tone="success" title={t('filesDownload.doneTitle')}>
          <p>{t('filesDownload.doneBody', {parts: prepared.parts.length})}</p>
        </Notice>
      )}
      {stage === 'failed' && error && (
        <Notice
          tone="danger"
          action={
            <Button variant="secondary" size="sm" icon="refresh" onClick={() => (prepared ? setStage('ready') : void prepare())}>
              {t('common.retry')}
            </Button>
          }>
          {t('filesDownload.failed', {message: error})}
        </Notice>
      )}
      {skipped.length > 0 && (stage === 'done' || stage === 'failed' || stage === 'next' || stage === 'ready') && <SkippedList items={skipped} title={t('filesDownload.skippedTitle', {count: skipped.length})} />}
    </div>
  );
}
