import {readFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';
import {chatSearch, parseChatSearch} from '../src/app/chat/search';

// CODE-8 (frontend): `/chat?c=` is validated once and every navigation is typed (no `as never` casts).
describe('chat search (CODE-8)', () => {
  it('keeps only a positive integer conversation id', () => {
    expect(parseChatSearch({c: '12'})).toEqual({c: 12});
    expect(parseChatSearch({c: 7})).toEqual({c: 7});
    for (const bad of [undefined, '', '0', '-3', '1.5', 'abc', '9007199254740993']) expect(parseChatSearch({c: bad})).toEqual({});
  });
  it('builds the search for a link', () => {
    expect(chatSearch(4)).toEqual({c: 4});
    expect(chatSearch()).toEqual({});
  });
  it('no router cast is left in the chat screens', () => {
    for (const f of ['src/app/chat/chat-screen.tsx', 'src/app/chat/members-dialog.tsx', 'src/app/chat/card-chip.tsx', 'src/app/chat/message-item.tsx', 'src/app/chat/create-card-dialog.tsx', 'src/app/notifications/panel.tsx'])
      expect(readFileSync(f, 'utf8'), f).not.toMatch(/as never/);
  });
});
