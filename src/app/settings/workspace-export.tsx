import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useState, type FormEvent} from 'react';

import {useI18n, useT, type MessageKey} from '../../i18n';
import {Button, buttonClass, Field, Icon, LoadingBlock, Modal, Notice, useToast} from '../../portal/ui';
import {call} from '../api';
import {bytesLabel} from '../cards/parts';
import {Link} from '../nav';
import {FilesDownload} from './files-download';
import {SettingsRow, SettingsSection} from './parts';

/** `GET /site-api/workspaces/:id/export` (src/server/routes/workspace-export.ts). */
type ExportRow = {
  id: number;
  status: 'queued' | 'running' | 'ready' | 'failed' | 'expired';
  sizeBytes: number;
  boards: number;
  cards: number;
  truncated: boolean;
  error: string | null;
  emailProblem: string | null;
  createdAt: string;
  finishedAt: string | null;
  expiresAt: string | null;
};
type ExportStatus = {available: boolean; upgradeAvailable: boolean; max: number; keepDays: number; today: number; running: boolean; latest: ExportRow | null};

const KNOWN_ERRORS = new Set(['forbidden', 'plan_feature', 'storage_unavailable', 'storage_full', 'storage_error', 'upload_failed', 'timeout', 'job_rejected']);
const statusKey = (workspaceId: number) => ['workspace-export', workspaceId];

/**
 * Settings › Import and export › Export the workspace (roadmap item 18, docs/product/features/import-export.md). Owners and
 * admins only (the parent mounts it for them); Team plan. The file is made by a background job: this section shows its
 * state (polled while it runs) and, when ready, a Download link to the route that checks access and redirects to a
 * short-lived link. Starting one asks for the workspace's name, typed (security.md A07). Nothing here holds a file id or a link to storage.
 */
export function WorkspaceExport({workspaceId, workspaceName}: {workspaceId: number; workspaceName: string}) {
  const t = useT();
  const {errorMessage, formatDateTime, formatNumber} = useI18n();
  const query = useQuery({
    queryKey: statusKey(workspaceId),
    queryFn: () => call<ExportStatus>('GET', `/workspaces/${workspaceId}/export`),
    refetchInterval: q => {
      const s = q.state.data?.latest?.status;
      return s === 'queued' || s === 'running' ? 5000 : false;
    },
  });
  const [asking, setAsking] = useState(false);
  const data = query.data;
  const latest = data?.latest ?? null;
  const busy = latest?.status === 'queued' || latest?.status === 'running' || !!data?.running;
  const atLimit = !!data && data.today >= data.max;

  return (
    <SettingsSection title={t('workspaceExport.title')} description={t('workspaceExport.description', {days: data?.keepDays ?? 7})}>
      {query.isPending ? (
        <LoadingBlock rows={2} />
      ) : query.isError || !data ? (
        <Notice
          tone="danger"
          action={
            <Button variant="secondary" icon="refresh" onClick={() => void query.refetch()}>
              {t('common.retry')}
            </Button>
          }>
          {errorMessage(query.error)}
        </Notice>
      ) : !data.available ? (
        <div className="lf-audit-locked">
          <div className="lf-audit-offer">
            <span className="lf-audit-lock" aria-hidden="true">
              <Icon name="lock" size={20} />
            </span>
            <h3>{t('workspaceExport.planTitle')}</h3>
            <p>{t('workspaceExport.planBody')}</p>
            {data.upgradeAvailable && (
              <Link to="/settings/billing" className={buttonClass()}>
                {t('workspaceExport.seePlans')}
              </Link>
            )}
          </div>
        </div>
      ) : (
        <>
          <SettingsRow label={t('workspaceExport.rowTitle')} description={t('workspaceExport.rowBody', {max: data.max})}>
            <Button
              icon="download"
              disabled={busy || atLimit}
              onClick={() => setAsking(true)}>
              {t('workspaceExport.start')}
            </Button>
          </SettingsRow>
          <ConfirmExport open={asking} onClose={() => setAsking(false)} workspaceId={workspaceId} workspaceName={workspaceName} days={data.keepDays} />
          <div className="lf-set-pad" aria-live="polite">
            {atLimit && !busy && <Notice tone="info">{t('workspaceExport.dailyLimit', {max: data.max})}</Notice>}
            {!latest && data.running && <p className="muted">{t('workspaceExport.otherRunning')}</p>}
            {latest && (latest.status === 'queued' || latest.status === 'running') && (
              <p className="muted" role="status">
                <span className="spinner" aria-hidden="true" /> {t('workspaceExport.working')}
              </p>
            )}
            {latest?.status === 'ready' && (
              <Notice tone="success" title={t('workspaceExport.readyTitle')}>
                <p>
                  {t('workspaceExport.readyBody', {
                    boards: formatNumber(latest.boards),
                    cards: formatNumber(latest.cards),
                    size: bytesLabel(latest.sizeBytes, formatNumber),
                    until: latest.expiresAt ? formatDateTime(latest.expiresAt) : '',
                  })}
                </p>
                {latest.truncated && <p>{t('workspaceExport.truncated')}</p>}
                {latest.emailProblem && <p>{t('workspaceExport.noEmail')}</p>}
                <a className={buttonClass({variant: 'secondary', size: 'sm'})} href={`/site-api/workspaces/${workspaceId}/export/${latest.id}/download`} download>
                  <Icon name="download" size={16} />
                  {t('workspaceExport.download')}
                </a>
                <FilesDownload workspaceId={workspaceId} exportId={latest.id} workspaceName={workspaceName} />
              </Notice>
            )}
            {latest?.status === 'expired' && <p className="muted">{t('workspaceExport.expired')}</p>}
            {latest?.status === 'failed' && (
              <Notice tone="danger">
                {t('workspaceExport.failed', {
                  reason: t(`workspaceExport.error.${latest.error && KNOWN_ERRORS.has(latest.error) ? latest.error : 'failed'}` as MessageKey),
                })}
              </Notice>
            )}
          </div>
        </>
      )}
    </SettingsSection>
  );
}

/** Everything in the workspace leaves in one file: the name is typed first, as for archiving (settings/workspace.tsx). */
function ConfirmExport({open, onClose, workspaceId, workspaceName, days}: {open: boolean; onClose: () => void; workspaceId: number; workspaceName: string; days: number}) {
  const t = useT();
  const {errorMessage} = useI18n();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [typed, setTyped] = useState('');
  const [mismatch, setMismatch] = useState(false);
  const start = useMutation({
    mutationFn: (confirmName: string) => call<{export: ExportRow}>('POST', `/workspaces/${workspaceId}/export`, {confirmName}),
  });
  const matches = typed.trim() === workspaceName.trim();
  const finish = () => {
    setTyped('');
    setMismatch(false);
    start.reset();
    onClose();
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (start.isPending) return;
    setMismatch(!matches);
    if (!matches) {
      document.getElementById('f-export-confirm')?.focus();
      return;
    }
    try {
      await start.mutateAsync(typed.trim());
    } catch {
      return; // Shown in the form below.
    }
    toast.success(t('workspaceExport.started'));
    void queryClient.invalidateQueries({queryKey: statusKey(workspaceId)});
    finish();
  };
  return (
    <Modal
      open={open}
      onClose={finish}
      dismissible={!start.isPending}
      title={t('workspaceExport.title')}
      description={t('workspaceExport.description', {days})}
      footer={
        <>
          <Button variant="secondary" onClick={finish} disabled={start.isPending}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form="export-form" pending={start.isPending} pendingLabel={t('workspaceExport.starting')}>
            {t('workspaceExport.start')}
          </Button>
        </>
      }>
      <form id="export-form" noValidate className="lf-form" onSubmit={event => void submit(event)}>
        <Field id="f-export-confirm" label={t('workspaceSettings.archive.confirmLabel', {name: workspaceName})} error={mismatch ? t('workspaceSettings.archive.mismatch') : undefined}>
          <input
            type="text"
            value={typed}
            placeholder={workspaceName}
            autoComplete="off"
            disabled={start.isPending}
            onChange={event => {
              setTyped(event.target.value);
              if (event.target.value.trim() === workspaceName.trim()) setMismatch(false);
            }}
          />
        </Field>
        {start.isError && (
          <p className="field-error" role="alert">
            {errorMessage(start.error)}
          </p>
        )}
      </form>
    </Modal>
  );
}
