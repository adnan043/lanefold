import {useQueryClient} from '@tanstack/react-query';
import {useNavigate} from '../nav';
import {useId, useState} from 'react';

import {useI18n, useT} from '../../i18n';
import {Icon, useToast} from '../../portal/ui';
import {createBoardFromTemplate, TEMPLATES, type TemplateId} from '../templates';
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
 * "Start a new board": each card makes a board with the template's lists and opens it. Shown under the boards
 * (and in the empty state), for workspace members and up. The preview draws the template's lists as small columns.
 */
export function TemplatesStrip({workspaceId}: {workspaceId: number}) {
  const t = useT();
  const {errorMessage} = useI18n();
  const toast = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<TemplateId | null>(null);
  const make = async (id: TemplateId, title: string) => {
    if (busy) return;
    setBusy(id);
    try {
      const boardId = await createBoardFromTemplate(workspaceId, id, title, t);
      await queryClient.invalidateQueries({queryKey: ['boards', workspaceId]});
      toast.success(t('boards.created'));
      void navigate({to: '/b/$boardId', params: {boardId: String(boardId)}});
    } catch (error) {
      toast.danger(errorMessage(error));
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="lf-list-section lf-bl-section" aria-labelledby="lf-tpl-title">
      <div className="lf-bl-head">
        <h2 id="lf-tpl-title">{t('bx.list.newHeading')}</h2>
        <p className="lf-bl-hint">{t('bx.list.newHint')}</p>
      </div>
      <ul className="lf-tpl-strip">
        {TEMPLATES.map(tpl => (
          <li key={tpl.id}>
            <button type="button" className="lf-tpl-card" disabled={busy !== null} aria-busy={busy === tpl.id} onClick={() => void make(tpl.id, t(tpl.title))}>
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
                <span className="lf-tpl-title">{busy === tpl.id ? t('bx.tpl.creating') : t(tpl.title)}</span>
                <span className="lf-settings-sub">{t(tpl.description)}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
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
