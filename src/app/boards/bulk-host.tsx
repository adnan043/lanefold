import {useSyncExternalStore} from 'react';

import {useI18n} from '../../i18n';
import {Button} from '../../portal/ui';
import {lazyWithRetry} from '../lazy';
import {loadStyles} from '../styles';
import type {Selection} from './selection';
import bulkCss from './bulk.css?url';

// The card ticks and the drag badge (card.tsx, canvas.tsx) use bulk.css too, so it loads with the board, not the bar.
void loadStyles(bulkCss);

/** The bar's code (actions, pickers, the bulk runner) loads the first time select mode is turned on (PERF-2). */
const bulkBarWidget = lazyWithRetry(() => import('./bulk-bar').then(m => m.BulkBar));
const BulkBarWidget = bulkBarWidget.Component;
type BarProps = Parameters<typeof import('./bulk-bar').BulkBar>[0];

/** The toolbar's "Select" switch: turns select mode on and off (off clears the ticks). */
export function SelectToggle({selection}: {selection: Selection}) {
  const t = useI18n().t;
  const mode = useSyncExternalStore(selection.subscribe, () => selection.get().mode, () => false);
  return (
    <Button type="button" variant="secondary" size="sm" icon="checklist" aria-pressed={mode} onPointerEnter={bulkBarWidget.preload} onFocus={bulkBarWidget.preload} onClick={() => selection.setMode(!mode)}>
      <span className="lf-head-label">{t('bulk.select')}</span>
    </Button>
  );
}

/** The bar, only while select mode is on. */
export function BulkBarHost(props: BarProps) {
  const mode = useSyncExternalStore(props.selection.subscribe, () => props.selection.get().mode, () => false);
  // The bar's chunk failed twice: leave select mode rather than show ticks with no actions.
  return mode ? <BulkBarWidget {...props} onLoadError={() => props.selection.reset()} /> : null;
}
