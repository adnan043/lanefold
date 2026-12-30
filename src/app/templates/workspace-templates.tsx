import type {UseQueryResult} from '@tanstack/react-query';

import {useT} from '../../i18n';
import {Button, ErrorNote} from '../../portal/ui';
import type {BoardTemplateItem, BoardTemplateList} from './board-templates';
import type {TemplateChoice} from './new-board-dialog';

/** How many columns a saved template's small preview draws (its lists, at most 6). */
export const previewColumns = (lists: number): number => Math.max(1, Math.min(6, lists));

/**
 * The workspace's own board templates, under the starters of "Start a new board". Nothing while loading or when the
 * workspace has none (the starters stay the way in); an error says so with Retry. Picking one opens the New board dialog.
 */
export function WorkspaceTemplates({query, items, onPick}: {workspaceId: number; query: UseQueryResult<BoardTemplateList>; items: BoardTemplateItem[]; onPick: (choice: TemplateChoice) => void}) {
  const t = useT();
  if (query.error) {
    return (
      <div className="btpl-ws-error">
        <ErrorNote error={query.error} title={t('btpl.listError')} />
        <Button variant="secondary" size="sm" icon="refresh" pending={query.isFetching} pendingLabel={t('common.loading')} onClick={() => void query.refetch()}>
          {t('common.retry')}
        </Button>
      </div>
    );
  }
  if (!items.length) return null;
  const canManage = query.data?.canManage ?? false;
  return (
    <div className="btpl-ws">
      <h3 className="btpl-ws-title">{t('btpl.workspaceHeading')}</h3>
      <ul className="lf-tpl-strip">
        {items.map(item => (
          <li key={item.id}>
            <button type="button" className="lf-tpl-card" onClick={() => onPick({kind: 'workspace', id: item.id, name: item.name, canDelete: item.mine || canManage})}>
              <span className="lf-tpl-preview" aria-hidden="true">
                {Array.from({length: previewColumns(item.lists)}, (_, i) => (
                  <span key={i} className="lf-tpl-lane">
                    {Array.from({length: 3 - (i % 3)}, (_, n) => (
                      <i key={n} />
                    ))}
                  </span>
                ))}
              </span>
              <span className="lf-tpl-text">
                <span className="lf-tpl-title" dir="auto">
                  {item.name}
                </span>
                <span className="lf-settings-sub" dir="auto">
                  {item.description || t('btpl.counts', {lists: item.lists, cards: item.cards})}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
