import {useState} from 'react';

import {useI18n, useT} from '../../i18n';
import {siteFetch} from '../../platform/browser';
import {Button, useToast} from '../../portal/ui';
import {type BoardT} from '../api';
import {exportBoard, type ExportFormat} from './export-logic';

/**
 * "Export board" in the board settings drawer (board admins; the server checks again on every page). The pages are
 * fetched through `siteFetch` and the file is saved from a Blob link: no API address is ever opened in a tab. One
 * export at a time; the count of cards read so far is announced while it runs.
 */
export function ExportSection({board}: {board: BoardT}) {
  const t = useT();
  const {errorMessage, formatNumber} = useI18n();
  const toast = useToast();
  const [running, setRunning] = useState<ExportFormat | null>(null);
  const [count, setCount] = useState(0);
  const [error, setError] = useState('');

  if (!board.canAdmin) return null;

  const run = async (format: ExportFormat) => {
    if (running) return;
    setRunning(format);
    setCount(0);
    setError('');
    try {
      const file = await exportBoard(board.id, format, url => siteFetch(url), setCount);
      const href = URL.createObjectURL(file.blob);
      const link = document.createElement('a');
      link.href = href;
      link.download = file.fileName;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(href), 10_000);
      toast.success(t('importExport.export.done'));
    } catch (e) {
      setError(t('importExport.export.failed', {message: errorMessage(e)}));
    } finally {
      setRunning(null);
    }
  };

  return (
    <fieldset className="lf-settings-group" aria-busy={running !== null}>
      <legend>{t('importExport.export.title')}</legend>
      <p className="lf-settings-sub">{t('importExport.export.hint')}</p>
      <div className="lf-settings-actions">
        <Button
          variant="secondary"
          icon="download"
          onClick={() => void run('json')}
          pending={running === 'json'}
          pendingLabel={t('importExport.export.working')}
          disabled={running !== null && running !== 'json'}>
          {t('importExport.export.json')}
        </Button>
        <Button
          variant="secondary"
          icon="download"
          onClick={() => void run('csv')}
          pending={running === 'csv'}
          pendingLabel={t('importExport.export.working')}
          disabled={running !== null && running !== 'csv'}>
          {t('importExport.export.csv')}
        </Button>
      </div>
      <p className="lf-settings-sub" role="status" aria-live="polite">
        {running !== null && count > 0 ? t('importExport.export.progress', {count: formatNumber(count)}) : ''}
      </p>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </fieldset>
  );
}
