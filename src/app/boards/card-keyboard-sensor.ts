import {KeyboardSensor} from '@dnd-kit/core';

import {storedShortcuts} from '../settings/prefs';

/**
 * dnd-kit's keyboard sensor, with one change for the card shortcuts (card-keys.ts): while single-key shortcuts are on,
 * plain Space and Enter on a focused card are the card's own keys (Space assigns me, Enter opens it), so a keyboard
 * drag is picked up with Shift+Space (or Shift+Enter). With single-key shortcuts off, Space and Enter pick it up as
 * before. Lists are unchanged. Arrows, Space / Enter to drop and Escape to cancel are unchanged once a drag has started.
 */
export class CardKeyboardSensor extends KeyboardSensor {
  static activators: typeof KeyboardSensor.activators = [
    {
      eventName: 'onKeyDown',
      handler: (event, options, context) => {
        // Cards only: a list is still picked up with Space or Enter on its header.
        const card = context.active.data.current?.type === 'card';
        if (card && !event.nativeEvent.shiftKey && storedShortcuts()) return false;
        return KeyboardSensor.activators[0]!.handler(event, options, context);
      },
    },
  ];
}

/** What a screen reader hears on a draggable card: the pick-up key depends on the shortcuts setting (read at render). */
export function dragInstructionsKey(): 'dnd.instructions' | 'dnd.instructionsShortcuts' {
  return storedShortcuts() ? 'dnd.instructionsShortcuts' : 'dnd.instructions';
}
