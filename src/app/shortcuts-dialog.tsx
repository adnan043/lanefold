import {Fragment} from 'react';
import {useT, type MessageKey} from '../i18n';
import {Modal} from '../portal/ui';
import {Kbd} from './shortcuts';

/** `seps`: what stands between the keys when it is not "then" (a chord with Ctrl): `+` for a chord, `/` for either key. */
export const SHORTCUT_GROUPS: {title: MessageKey; items: {keys: string[]; label: MessageKey; seps?: string[]}[]}[] = [
  {
    title: 'shortcuts.general',
    items: [
      {keys: ['?'], label: 'shortcuts.help'},
      {keys: ['/'], label: 'shortcuts.search'},
      {keys: ['Ctrl', 'K'], label: 'shortcuts.palette'},
    ],
  },
  {
    title: 'shortcuts.navigation',
    items: [
      {keys: ['g', 'b'], label: 'shortcuts.goBoards'},
      {keys: ['g', 'm'], label: 'shortcuts.goMyDay'},
    ],
  },
  {title: 'shortcuts.create', items: [{keys: ['n'], label: 'shortcuts.new'}]},
  {title: 'shortcuts.board', items: [{keys: ['x'], label: 'shortcuts.selectCard'}]},
  // Card-level keys (docs/product/features/card-shortcuts.md): the focused or hovered card on the Board view, or the open card.
  {
    title: 'shortcuts.card',
    items: [
      {keys: ['Enter'], label: 'shortcuts.cardOpen'},
      {keys: ['e'], label: 'shortcuts.cardEdit'},
      {keys: ['l'], label: 'shortcuts.cardLabels'},
      {keys: ['m'], label: 'shortcuts.cardMembers'},
      {keys: ['d'], label: 'shortcuts.cardDue'},
      {keys: ['Space'], label: 'shortcuts.cardAssign'},
      {keys: ['1', '2', '3', '4'], label: 'shortcuts.cardPriority', seps: ['/', '/', '/']},
      {keys: ['[', ']'], label: 'shortcuts.cardMoveList', seps: ['/']},
      {keys: ['Shift', '↑', '↓'], label: 'shortcuts.cardReorder', seps: ['+', '/']},
      {keys: ['Esc'], label: 'shortcuts.escape'},
    ],
  },
];

export function ShortcutsDialog({open, setOpen}: {open: boolean; setOpen: (value: boolean) => void}) {
  const t = useT();
  return (
    <Modal open={open} onClose={() => setOpen(false)} title={t('shortcuts.title')} description={t('shortcuts.lead')}>
      <div className="lf-shortcuts">
        {SHORTCUT_GROUPS.map(group => (
          <section key={group.title} aria-labelledby={`sc-${group.title}`}>
            <h3 id={`sc-${group.title}`} className="lf-shortcuts-title">
              {t(group.title)}
            </h3>
            <dl className="lf-shortcuts-list">
              {group.items.map(item => (
                <div key={item.label} className="lf-shortcuts-row">
                  <dt>{t(item.label)}</dt>
                  <dd>
                    {item.keys.map((key, i) => (
                      <Fragment key={key}>
                        {i > 0 && <span className="lf-shortcuts-then">{item.seps?.[i - 1] ?? (item.keys[0] === 'Ctrl' ? '+' : t('shortcuts.then'))}</span>}
                        <Kbd>{key}</Kbd>
                      </Fragment>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Modal>
  );
}
