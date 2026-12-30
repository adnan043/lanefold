import {useQuery, useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';

import {useI18n} from '../../i18n';
import {Icon, Menu, useToast} from '../../portal/ui';
import type {BoardT} from '../api';
import {flowButtonsQuery, flowsApi} from './queries';

/**
 * "Buttons" menu in the board header (docs/product/features/flows-expansion.md): the board's board buttons, for people
 * who can write on it. A press starts the flow over up to 200 cards in the background and says how many.
 */
export function BoardButtons({board}: {board: BoardT}) {
  const {t, errorMessage} = useI18n();
  const toast = useToast();
  const queryClient = useQueryClient();
  const allowed = board.canWrite && !board.archived;
  const query = useQuery({...flowButtonsQuery(board.id), enabled: allowed});
  const [busy, setBusy] = useState(false);
  const buttons = query.data?.board ?? [];
  if (!allowed || buttons.length === 0) return null;

  const press = async (flowId: number) => {
    setBusy(true);
    try {
      const {queued} = await flowsApi.pressBoard(flowId);
      if (queued === 0) toast.info(t('flows.buttons.noCards'));
      else toast.success(t('flows.buttons.started', {count: queued}));
    } catch (error) {
      toast.danger(errorMessage(error));
      void queryClient.invalidateQueries({queryKey: flowButtonsQuery(board.id).queryKey});
    } finally {
      setBusy(false);
    }
  };

  return (
    <Menu
      label={t('flows.buttons.title')}
      align="end"
      disabled={busy}
      items={buttons.map(button => ({label: button.name, icon: 'zap', onSelect: () => void press(button.id)}))}
      trigger={
        <>
          <Icon name="zap" size={16} />
          <span className="lf-head-label">{t('flows.buttons.title')}</span>
        </>
      }
    />
  );
}
