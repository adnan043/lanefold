import {useMutation} from '@tanstack/react-query';
import {type FormEvent, useRef, useState} from 'react';

import {api, ApiError, read} from '../api';
import {Button, Card, ErrorNote, Field, Notice, useConfirm, useToast} from '../ui';

/**
 * DATA-7 (`site:restore:manage`): the "After a restore" card on /dashboard Users. docs/product/RUNBOOK.md §3e.
 *
 * Download: reads the ledger page by page (`GET /site-api/restore-ledger?after=`) and saves one JSON file. It holds no
 * name and no address. Upload: reads the file in the browser and sends it 100 entries at a time
 * (`POST /site-api/restore-ledger/replay`), in order, then says what was done in words.
 */
type LedgerFile = {format: string; version: number; keyCheck: string; entries: unknown[]};
type Page = LedgerFile & {next: string | null};
type Replay = {
  erased: number;
  alreadyGone: number;
  blocked: {u: number; reason: string}[];
  suppressed: number;
  unsuppressed: number;
  keyMismatch: number;
};

const PART = 100;
/** A file bigger than this is not one of ours (a year of a busy site is a few MB). */
const MAX_FILE_BYTES = 50 * 1024 * 1024;

const BLOCK_WORDS: Record<string, string> = {
  last_workspace_owner: 'is again the last owner of a workspace with other members',
  workspace_has_guests: 'is again the only member of a workspace whose boards have guests',
  paid_workspace: 'again has a paid workspace whose plan renews',
  paying_subscription: 'again pays a subscription that renews',
};

export function RestoreLedgerCard() {
  const toast = useToast();
  const confirm = useConfirm();
  const fileInput = useRef<HTMLInputElement | null>(null);
  const [fileError, setFileError] = useState<string | undefined>();
  const [progress, setProgress] = useState<string | null>(null);
  const [done, setDone] = useState<Replay | null>(null);

  const download = useMutation({
    mutationFn: async () => {
      let after = '';
      let file: LedgerFile | null = null;
      // Keyset pages of 1,000 until there is no next one.
      for (;;) {
        const page = await read<Page>(api['restore-ledger'].$get({query: {after}}));
        file = file ?? {format: page.format, version: page.version, keyCheck: page.keyCheck, entries: []};
        file.entries.push(...page.entries);
        if (!page.next) break;
        after = page.next;
      }
      const blob = new Blob([JSON.stringify(file)], {type: 'application/json'});
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `lanefold-restore-ledger-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      URL.revokeObjectURL(url);
      return file.entries.length;
    },
    onSuccess: n => toast.success(n === 1 ? 'Saved 1 entry.' : `Saved ${n.toLocaleString('en-US')} entries.`),
  });

  const replay = useMutation({
    mutationFn: async (file: LedgerFile) => {
      const total: Replay = {erased: 0, alreadyGone: 0, blocked: [], suppressed: 0, unsuppressed: 0, keyMismatch: 0};
      for (let i = 0; i < file.entries.length; i += PART) {
        setProgress(`Applying ${Math.min(i + PART, file.entries.length).toLocaleString('en-US')} of ${file.entries.length.toLocaleString('en-US')}…`);
        const part = await read<Replay>(
          api['restore-ledger'].replay.$post({
            json: {format: file.format, version: file.version, keyCheck: file.keyCheck, entries: file.entries.slice(i, i + PART)} as never,
          })
        );
        total.erased += part.erased;
        total.alreadyGone += part.alreadyGone;
        total.blocked.push(...part.blocked);
        total.suppressed += part.suppressed;
        total.unsuppressed += part.unsuppressed;
        total.keyMismatch += part.keyMismatch;
      }
      return total;
    },
    onSuccess: result => {
      setDone(result);
      toast.success('The ledger was applied.');
    },
    onError: err => {
      if (err instanceof ApiError && err.fields.file) setFileError(err.fields.file);
    },
    onSettled: () => setProgress(null),
  });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setDone(null);
    replay.reset();
    const file = fileInput.current?.files?.[0];
    if (!file) {
      setFileError('Choose the ledger file you downloaded before the restore.');
      fileInput.current?.focus();
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setFileError('This file is too large to be a Lanefold restore ledger.');
      fileInput.current?.focus();
      return;
    }
    let parsed: LedgerFile;
    try {
      parsed = JSON.parse(await file.text()) as LedgerFile;
      if (parsed?.format !== 'lanefold-restore-ledger' || !Array.isArray(parsed.entries)) throw new Error('not ours');
    } catch {
      setFileError('This is not a Lanefold restore ledger file.');
      fileInput.current?.focus();
      return;
    }
    if (parsed.entries.length === 0) {
      setFileError('This file has no entries: nothing to apply.');
      fileInput.current?.focus();
      return;
    }
    setFileError(undefined);
    const ok = await confirm({
      title: 'Apply the ledger to this site?',
      body: `Accounts in it that are back after the restore are deleted again, with everything their deletion removed the first time, and the email opt-outs in it apply again. ${parsed.entries.length.toLocaleString('en-US')} entries. This cannot be undone.`,
      confirmLabel: 'Apply the ledger',
      tone: 'danger',
    });
    if (ok) replay.mutate(parsed);
  };

  return (
    <Card
      title="After a restore"
      description="Deleted accounts and email opt-outs are kept in a ledger. A database restored from a backup brings back accounts deleted since that backup: re-apply the ledger right after a restore.">
      <div className="form-stack">
        <Notice tone="info" title="Before you restore a backup">
          Download the ledger here first, on the live site, and keep the file: the restore replaces it with the older copy in the backup.
          It holds no names and no email addresses.
        </Notice>
        <div className="form-actions">
          <Button variant="secondary" icon="download" pending={download.isPending} pendingLabel="Preparing…" onClick={() => download.mutate()}>
            Download the ledger
          </Button>
        </div>
        {download.error && <ErrorNote error={download.error} title="Could not download the ledger" />}

        <form className="form-stack" noValidate onSubmit={event => void submit(event)}>
          <Field id="f-ledger-file" label="Ledger file to apply" hint="The .json file you downloaded before the restore." error={fileError}>
            <input
              ref={fileInput}
              type="file"
              accept="application/json,.json"
              onChange={() => setFileError(undefined)}
              disabled={replay.isPending}
            />
          </Field>
          <div className="form-actions">
            <Button type="submit" variant="danger" icon="refresh" pending={replay.isPending} pendingLabel={progress ?? 'Applying…'}>
              Apply the ledger
            </Button>
          </div>
        </form>
        {replay.error && !(replay.error instanceof ApiError && replay.error.fields.file) && (
          <ErrorNote error={replay.error} title="The ledger was not fully applied. Apply the same file again: what is done stays done." />
        )}
        {done && <ReplayReport result={done} />}
      </div>
    </Card>
  );
}

function ReplayReport({result}: {result: Replay}) {
  const n = (count: number, one: string, many: string) => `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;
  return (
    <Notice tone={result.blocked.length || result.keyMismatch ? 'warning' : 'success'} title="Ledger applied">
      {n(result.erased, 'account was', 'accounts were')} deleted again; {n(result.alreadyGone, 'was', 'were')} already gone.{' '}
      {n(result.suppressed, 'opt-out was', 'opt-outs were')} put back and {n(result.unsuppressed, 'was', 'were')} lifted again.
      {result.keyMismatch > 0 && (
        <> {n(result.keyMismatch, 'opt-out entry was', 'opt-out entries were')} skipped: the file comes from a site with another email key.</>
      )}
      {result.blocked.length > 0 && (
        <>
          {' '}
          These accounts could not be deleted yet; fix the reason, then apply the same file again:
          <ul>
            {result.blocked.slice(0, 20).map(b => (
              <li key={b.u}>
                Account #{b.u} {BLOCK_WORDS[b.reason] ?? 'cannot be deleted right now'}.
              </li>
            ))}
          </ul>
          {result.blocked.length > 20 && <>and {result.blocked.length - 20} more.</>}
        </>
      )}
    </Notice>
  );
}
