import {useState} from 'react';

import {useI18n, useT} from '../../i18n';
import {Switch} from '../../portal/ui';
import type {BoardT} from '../api';
import type {BoardActions} from './actions';

/**
 * "Card aging" in the board settings drawer (docs/product/features/card-covers-aging.md): cards that sit in one list
 * fade on the board after 7, 14 and 28 days. Off by default, separate from the stale-card reminders. Board admins only;
 * the server checks again (PATCH /boards/:id). Saves at once; the switch is disabled while it saves, and a failure is
 * said under it (the board keeps the old value).
 */
export function CardAgingSetting({board, actions}: {board: BoardT; actions: BoardActions}) {
  const t = useT();
  const {errorMessage} = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const change = async (next: boolean) => {
    setBusy(true);
    setError('');
    try {
      await actions.updateBoard({cardAging: next});
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <fieldset className="lf-settings-group" aria-busy={busy}>
      <legend>{t('boards.cardAging.title')}</legend>
      <Switch
        label={t('boards.cardAging.label')}
        description={t('boards.cardAging.hint')}
        checked={board.cardAging === true}
        pending={busy}
        disabled={board.archived}
        onChange={value => void change(value)}
      />
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </fieldset>
  );
}
