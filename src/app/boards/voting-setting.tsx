import {useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';

import {useI18n, useT} from '../../i18n';
import {Switch} from '../../portal/ui';
import type {BoardT} from '../api';
import type {BoardActions} from './actions';

/**
 * "Voting" in the board settings drawer (docs/product/features/card-voting.md): members may give each card one vote.
 * Off by default. Turning it off hides the votes and refuses new ones; the votes are kept and show again when it is
 * turned back on. Board admins only; the server checks again (PATCH /boards/:id). Saves at once; the switch is disabled
 * while it saves, and a failure is said under it (the board keeps the old value).
 */
export function VotingSetting({board, actions}: {board: BoardT; actions: BoardActions}) {
  const t = useT();
  const {errorMessage} = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const queryClient = useQueryClient();
  const change = async (next: boolean) => {
    setBusy(true);
    setError('');
    try {
      await actions.updateBoard({voting: next});
      // Turned on: read the board again, so my own earlier votes (kept while it was off) show on the cards.
      if (next) void queryClient.invalidateQueries({queryKey: ['board', board.id]});
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <fieldset className="lf-settings-group" aria-busy={busy}>
      <legend>{t('boards.voting.title')}</legend>
      <Switch
        label={t('boards.voting.label')}
        description={t('boards.voting.hint')}
        checked={board.voting === true}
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
