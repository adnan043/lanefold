import {useEffect, useRef, useState} from 'react';

import {useI18n, useT} from '../../i18n';
import {useToast} from '../../portal/ui';

const MAX = 80;

/**
 * The board's name in its header (Trello): plain text, or for a board admin a button that turns into a field. Enter or
 * leaving the field saves; Esc puts the old name back. An empty or unchanged name saves nothing. The server checks
 * the length and the admin role again (PATCH /boards/:id); a refusal is said in a toast and the old name comes back.
 */
export function BoardName({name, canRename, onRename}: {name: string; canRename: boolean; onRename: (name: string) => Promise<void>}) {
  const t = useT();
  const toast = useToast();
  const {errorMessage} = useI18n();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(name);
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!editing) setValue(name);
  }, [name, editing]);
  useEffect(() => {
    if (editing) input.current?.select();
  }, [editing]);

  if (!canRename) {
    return (
      <span className="lf-bh-name" dir="auto">
        {name}
      </span>
    );
  }
  const stop = (focusButton: boolean) => {
    setEditing(false);
    if (focusButton) window.setTimeout(() => button.current?.focus(), 0);
  };
  const save = async (focusButton: boolean) => {
    const next = value.trim();
    if (saving) return;
    if (!next || next === name) {
      setValue(name);
      stop(focusButton);
      return;
    }
    setSaving(true);
    try {
      await onRename(next);
      stop(focusButton);
    } catch (error) {
      toast.danger(errorMessage(error));
      setValue(name);
      stop(focusButton);
    } finally {
      setSaving(false);
    }
  };
  if (editing) {
    return (
      <input
        ref={input}
        className="lf-bh-name-input"
        dir="auto"
        value={value}
        maxLength={MAX}
        aria-label={t('boards.nameLabel')}
        aria-busy={saving || undefined}
        disabled={saving}
        onChange={event => setValue(event.target.value)}
        onBlur={() => void save(false)}
        onKeyDown={event => {
          if (event.key === 'Enter') {
            event.preventDefault();
            void save(true);
          } else if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            setValue(name);
            stop(true);
          }
        }}
      />
    );
  }
  return (
    <button ref={button} type="button" className="lf-bh-name lf-bh-name-btn" dir="auto" title={t('boards.renameHint')} onClick={() => setEditing(true)}>
      {name}
    </button>
  );
}
