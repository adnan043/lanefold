import {useQuery, useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';

import {useI18n} from '../../i18n';
import {Button, useToast} from '../../portal/ui';
import {Section} from '../cards/parts';
import {cardDetailQuery, type DetailT} from '../cards/use-card';
import {runMessageKey} from './logic';
import {flowButtonsQuery, flowsApi} from './queries';
import flowsCss from './flows.css?url';
import {loadStyles} from '../styles';

void loadStyles(flowsCss);

/**
 * "Buttons" on the card panel (docs/product/features/flows-expansion.md): the board's card buttons, for people who can
 * write on the board. A press runs that flow on this card now and says what happened. Nothing shows when the board has
 * no card button.
 */
export function CardButtons({detail}: {detail: DetailT}) {
  const {t, errorMessage} = useI18n();
  const toast = useToast();
  const queryClient = useQueryClient();
  const {card} = detail;
  const allowed = detail.canWrite && !card.archived;
  const query = useQuery({...flowButtonsQuery(card.boardId), enabled: allowed});
  const [busy, setBusy] = useState<number | null>(null);
  const buttons = query.data?.card ?? [];
  if (!allowed || buttons.length === 0) return null;

  const press = async (flowId: number) => {
    setBusy(flowId);
    try {
      const result = await flowsApi.pressCard(flowId, card.id);
      const key = runMessageKey(result);
      if (result.status === 'failed' || result.status === 'limit') toast.danger(t(key));
      else if (result.status === 'skipped') toast.info(t(key));
      else toast.success(t(key));
      // What the flow changed shows on the panel (the board follows through its own sync).
      void queryClient.invalidateQueries({queryKey: cardDetailQuery(card.id).queryKey});
    } catch (error) {
      toast.danger(errorMessage(error));
      // A button turned off or deleted meanwhile: the list is re-read.
      void queryClient.invalidateQueries({queryKey: flowButtonsQuery(card.boardId).queryKey});
    } finally {
      setBusy(null);
    }
  };

  return (
    <Section id={`cd-buttons-${card.id}`} icon="zap" title={t('flows.buttons.title')}>
      <div className="lf-flow-buttons">
        {buttons.map(button => (
          <Button key={button.id} variant="secondary" size="sm" icon="zap" pending={busy === button.id} pendingLabel={t('flows.buttons.running')} disabled={busy !== null && busy !== button.id} onClick={() => void press(button.id)}>
            {button.name}
          </Button>
        ))}
      </div>
    </Section>
  );
}
