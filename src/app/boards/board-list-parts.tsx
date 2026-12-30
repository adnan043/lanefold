import {useQuery} from '@tanstack/react-query';
import {useEffect, useId, useState} from 'react';

import {useT} from '../../i18n';
import {Icon} from '../../portal/ui';
import {TEMPLATES} from '../templates';
import {boardTemplatesQuery} from '../templates/board-templates';
import {NewBoardFromTemplateDialog, type TemplateChoice} from '../templates/new-board-dialog';
import {forgetStarter, peekStarter} from '../templates/pending-starter';
import {WorkspaceTemplates} from '../templates/workspace-templates';
import {ArchivedBoards, useArchivedBoards} from './archive-panel';
import {countLabel} from './archive-logic';
import boardListCss from './board-list.css?url';
import settingsCss from './settings.css?url';
import {loadStyles} from '../styles';

// This module's CSS loads with its chunk, not in the /app host page (styles.ts).
void loadStyles(settingsCss, boardListCss);

/** How many card bars each list of a template's preview shows: a fixed, varied rhythm (3, 2, 1, 3…), not data. */
export const previewBars = (index: number): number => 3 - (index % 3);

/**
 * "Start a new board": the starters, then the workspace's own board templates. Picking one opens the New board dialog
 * (name, preview, Keep cards: `src/app/templates/new-board-dialog.tsx`). Shown under the boards (and in the empty
 * state), for workspace members and up. A starter picked on the public gallery (`?template=`) opens its dialog once.
 */
export function TemplatesStrip({workspaceId}: {workspaceId: number}) {
  const t = useT();
  const [choice, setChoice] = useState<TemplateChoice | null>(null);
  const saved = useQuery(boardTemplatesQuery(workspaceId));
  useEffect(() => {
    const pending = peekStarter();
    if (!pending) return;
    forgetStarter();
    setChoice({kind: 'builtin', id: pending});
  }, []);
  const items = saved.data?.items ?? [];
  return (
    <section className="lf-list-section lf-bl-section" aria-labelledby="lf-tpl-title">
      <div className="lf-bl-head">
        <h2 id="lf-tpl-title">{t('bx.list.newHeading')}</h2>
        <p className="lf-bl-hint">{t('bx.list.newHint')}</p>
      </div>
      <ul className="lf-tpl-strip">
        {TEMPLATES.map(tpl => (
          <li key={tpl.id}>
            <button type="button" className="lf-tpl-card" onClick={() => setChoice({kind: 'builtin', id: tpl.id})}>
              <span className="lf-tpl-preview" aria-hidden="true">
                {tpl.lanes.length === 0 ? (
                  <span className="lf-tpl-blank">
                    <Icon name="plus" size={16} />
                  </span>
                ) : (
                  tpl.lanes.map((lane, i) => (
                    <span key={lane} className="lf-tpl-lane">
                      {Array.from({length: previewBars(i)}, (_, n) => (
                        <i key={n} />
                      ))}
                    </span>
                  ))
                )}
              </span>
              <span className="lf-tpl-text">
                <span className="lf-tpl-title">{t(tpl.title)}</span>
                <span className="lf-settings-sub">{t(tpl.description)}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      <WorkspaceTemplates workspaceId={workspaceId} query={saved} items={items} onPick={setChoice} />
      <NewBoardFromTemplateDialog workspaceId={workspaceId} choice={choice} onClose={() => setChoice(null)} />
    </section>
  );
}

/**
 * "Archived boards" under the list: one slim row with the count ("None", or what is loaded, "+" while more pages
 * wait); it opens the list with Restore. The count is the list's own first page (the same cache), so opening costs
 * no second read.
 */
export function ArchivedBoardsSection({workspaceId}: {workspaceId: number}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const query = useArchivedBoards(workspaceId, true);
  const loaded = query.data?.pages.reduce((n, p) => n + p.items.length, 0);
  const count = loaded === undefined ? null : loaded === 0 ? t('bx.list.archivedNone') : countLabel(loaded, !!query.hasNextPage);
  return (
    <section className="lf-bl-arch" aria-label={t('bx.archive.boards')}>
      <button type="button" className="lf-bl-arch-toggle" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(o => !o)}>
        <Icon name="archive" size={16} />
        <span className="lf-bl-arch-name">{t('bx.archive.boards')}</span>
        {count !== null && <span className="lf-bl-arch-count">{count}</span>}
        <Icon name="chevron-down" size={16} className="lf-bl-arch-chev" />
      </button>
      <div id={panelId} className="lf-bl-arch-body" hidden={!open}>
        <ArchivedBoards workspaceId={workspaceId} open={open} />
      </div>
    </section>
  );
}
