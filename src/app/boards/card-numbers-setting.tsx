import {useState} from 'react';

import {useI18n, useT} from '../../i18n';
import {Switch} from '../../portal/ui';
import type {BoardT} from '../api';
import type {BoardActions} from './actions';

/**
 * "Show card numbers" in the board settings drawer: each card's #n on its face, for everyone on the board. Off by
 * default (Trello shows none). Board admins only; the server checks again (PATCH /boards/:id). Saves at once; the switch
 * is disabled while it saves, and a failure is said under it (the board keeps the old value).
 */
export function CardNumbersSetting({board, actions}: {board: BoardT; actions: BoardActions}) {
  const t = useT();
  const {errorMessage} = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const change = async (next: boolean) => {
    setBusy(true);
    setError('');
    try {
      await actions.updateBoard({cardNumbers: next});
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <fieldset className="lf-settings-group" aria-busy={busy}>
      <legend>{t('boards.cardNumbers.title')}</legend>
      <Switch
        label={t('boards.cardNumbers.label')}
        description={t('boards.cardNumbers.hint')}
        checked={board.cardNumbers === true}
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
