import {useRef, useState} from 'react';

import {useT} from '../../i18n';
import {Button, useToast} from '../../portal/ui';
import {Popover} from '../../portal/ui/popover';
import {COVER_COLORS, isCoverColor, type CoverColor} from '../../lib/card-cover';
import {useAction} from './parts';
import type {CardActions, CoverChoice, DetailT} from './use-card';

/** The cover the card has now, as the picker would set it (for Undo). */
function currentCover(detail: DetailT): CoverChoice {
  const {card} = detail;
  if (card.coverAttachmentId != null) return {attachmentId: card.coverAttachmentId};
  if (isCoverColor(card.coverColor)) return {color: card.coverColor, full: card.coverFull === true};
  return null;
}

/**
 * The card panel's **Cover** button and its picker (docs/product/features/card-covers-aging.md): Size (strip or full,
 * for a colour), the ten colours, the card's images, and Remove. One cover at a time; each change is one save, then a
 * toast with Undo that puts the previous cover back. The board's quick menu ("Change cover") presses this button.
 */
export function CoverButton({detail, actions}: {detail: DetailT; actions: CardActions}) {
  const t = useT();
  const toast = useToast();
  const {busy, run} = useAction();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const now = currentCover(detail);
  const color = now && 'color' in now ? now.color : null;
  const full = now !== null && 'color' in now && now.full;
  const imageId = now && 'attachmentId' in now ? now.attachmentId : null;
  const images = detail.attachments.filter(a => a.isFile && a.isImage && !a.url);
  const saving = busy === 'cover';

  const choose = (next: CoverChoice) => {
    if (saving) return;
    const before = currentCover(detail);
    void run('cover', async () => {
      await actions.setCover(next);
      toast.success(t(next === null ? 'cover.removed' : 'cover.changed'), {
        action: {label: t('card.undo'), onSelect: () => void run('cover', () => actions.setCover(before))},
      });
    });
  };
  const colorName = (c: CoverColor) => t(`cover.color.${c}` as 'cover.color.green');

  return (
    <>
      <Button
        ref={anchor}
        id="cd-cover-button"
        size="sm"
        variant="secondary"
        icon="image"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(o => !o)}>
        {t('cd.cover')}
      </Button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={anchor} label={t('cover.title')} className="cd-pop cv-pop">
        <div aria-busy={saving}>
          <h4 className="cv-title">{t('cover.title')}</h4>

          <p className="cv-label" id="cv-size-label">
            {t('cover.size')}
          </p>
          <div className="cv-sizes" role="group" aria-labelledby="cv-size-label">
            {(['strip', 'full'] as const).map(size => (
              <button
                key={size}
                type="button"
                className="cv-size"
                data-size={size}
                {...(color ? {'data-cover-color': color} : {})}
                aria-pressed={color !== null && (size === 'full') === full}
                aria-label={t(size === 'full' ? 'cover.sizeFull' : 'cover.sizeStrip')}
                title={color ? undefined : t('cover.sizeHint')}
                disabled={color === null || saving}
                onClick={() => color && choose({color, full: size === 'full'})}>
                <i />
                {size === 'strip' && (
                  <>
                    <b />
                    <em />
                  </>
                )}
              </button>
            ))}
          </div>

          <p className="cv-label" id="cv-colors-label">
            {t('cover.colors')}
          </p>
          <div className="cv-swatches" role="group" aria-labelledby="cv-colors-label">
            {COVER_COLORS.map(c => (
              <button
                key={c}
                type="button"
                className="cv-swatch"
                data-cover-color={c}
                aria-pressed={color === c}
                aria-label={colorName(c)}
                title={colorName(c)}
                disabled={saving}
                onClick={() => choose(color === c ? null : {color: c, full})}
              />
            ))}
          </div>

          {images.length > 0 && (
            <>
              <p className="cv-label" id="cv-images-label">
                {t('cover.images')}
              </p>
              <div className="cv-images" role="group" aria-labelledby="cv-images-label">
                {images.slice(0, 6).map(a => (
                  <button
                    key={a.id}
                    type="button"
                    className="cv-image"
                    aria-pressed={imageId === a.id}
                    aria-label={t('cover.useImage', {name: a.name})}
                    disabled={saving}
                    onClick={() => choose(imageId === a.id ? null : {attachmentId: a.id})}>
                    <img src={`/site-api/attachments/${a.id}/view`} alt="" loading="lazy" decoding="async" />
                  </button>
                ))}
              </div>
            </>
          )}

          {now !== null && (
            <Button className="cv-remove" variant="secondary" size="sm" icon="x" block pending={saving} pendingLabel={t('cover.saving')} onClick={() => choose(null)}>
              {t('cd.coverRemove')}
            </Button>
          )}
        </div>
      </Popover>
    </>
  );
}
