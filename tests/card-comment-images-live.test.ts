import {QueryClient, QueryObserver} from '@tanstack/react-query';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {describe, expect, it} from 'vitest';

import {attachmentMarkdown, insertOnOwnLine} from '../src/app/cards/comment-files';
import {refreshOpenCards} from '../src/app/use-board-sync';
import {attachmentRef, Markdown} from '../src/lib/markdown';

// The card panel, Trello's way: a picture put in the comment box sits inside that one comment, and the panel and its
// activity follow changes (ours and other people's) without a reload.
const html = (source: string) => renderToStaticMarkup(createElement(Markdown, {source}));

describe('a picture inside a comment', () => {
  it('shows one of the app’s own attachments, opening full size in a new tab', () => {
    const out = html('Broken on Safari\n![safari.png](attachment:12)');
    expect(out).toContain('Broken on Safari');
    expect(out).toContain('<a class="md-image" href="/site-api/attachments/12/view" target="_blank" rel="noopener noreferrer">');
    expect(out).toContain('<img src="/site-api/attachments/12/view" alt="safari.png" loading="lazy" decoding="async"/>');
  });
  it('links any other attached file', () => {
    expect(html('[report.pdf](attachment:7)')).toContain('<a href="/site-api/attachments/7/view" target="_blank" rel="noopener noreferrer">report.pdf</a>');
  });
  it('never loads a picture from anywhere else (no tracking pixels): an outside target stays a plain link', () => {
    const out = html('![pixel](https://tracker.example/p.png)');
    expect(out).not.toContain('<img');
    expect(out).toContain('!<a href="https://tracker.example/p.png"');
  });
  it('accepts only a plain attachment number', () => {
    for (const target of ['attachment:0', 'attachment:abc', 'attachment:12/../1', 'attachment:-3', ' attachment:1 2', 'attachment:1234567890123']) {
      expect(attachmentRef(target), target).toBeNull();
      expect(html(`![x](${target})`), target).not.toContain('<img');
    }
    expect(attachmentRef('attachment:42')).toBe(42);
  });
  it('escapes the picture’s name', () => {
    const out = html('![a" onerror="alert(1)](attachment:3)');
    expect(out).toContain('alt="a&quot; onerror=&quot;alert(1)"');
    expect(out).not.toContain('onerror="');
  });
});

describe('the comment box puts a file into the text', () => {
  it('a picture as an image, any other file as a link, names that cannot break the brackets', () => {
    expect(attachmentMarkdown({id: 5, name: 'shot.png', isImage: true})).toBe('![shot.png](attachment:5)');
    expect(attachmentMarkdown({id: 6, name: 'notes [v2].pdf', isImage: false})).toBe('[notes v2 .pdf](attachment:6)');
    expect(attachmentMarkdown({id: 7, name: ']]\n', isImage: true})).toBe('![file](attachment:7)');
  });
  it('on its own line where the cursor is, then renders inside the same comment', () => {
    const at = 'Fixed it'.length;
    const next = insertOnOwnLine('Fixed it see below', at, '![a.png](attachment:9)');
    expect(next.text).toBe('Fixed it\n![a.png](attachment:9)\n see below');
    expect(next.text.slice(0, next.caret)).toBe('Fixed it\n![a.png](attachment:9)\n');
    expect(insertOnOwnLine('', 0, 'X').text).toBe('X\n');
    expect(insertOnOwnLine('line\n', 5, 'X').text).toBe('line\nX\n');
    const out = html(next.text);
    expect(out.match(/<p>/g)?.length).toBe(1);
    expect(out).toContain('<img');
  });
});

describe('an open card follows the board sync', () => {
  const setup = () => {
    const qc = new QueryClient({defaultOptions: {queries: {retry: false, staleTime: Infinity}}});
    const open = (id: number, rev: string) => {
      qc.setQueryData(['card', id], {card: {rev}});
      qc.setQueryData(['card-activity', id], {pages: [], pageParams: []});
      // A panel on screen: an observer that never fetches by itself.
      new QueryObserver(qc, {queryKey: ['card', id], queryFn: () => new Promise(() => undefined), staleTime: Infinity}).subscribe(() => undefined);
    };
    const stale = (key: unknown[]) => qc.getQueryState(key)?.isInvalidated ?? false;
    return {qc, open, stale};
  };

  it('re-reads an open card someone else changed, with its activity', () => {
    const {qc, open, stale} = setup();
    open(5, '10');
    refreshOpenCards(qc, {cards: [{id: 5, rev: '11'} as never]});
    expect(stale(['card', 5])).toBe(true);
    expect(stale(['card-activity', 5])).toBe(true);
  });
  it('leaves it alone when the panel already holds that rev (our own write)', () => {
    const {qc, open, stale} = setup();
    open(5, '11');
    refreshOpenCards(qc, {cards: [{id: 5, rev: '11'} as never]});
    expect(stale(['card', 5])).toBe(false);
  });
  it('ignores cards that are not open and changes to other cards', () => {
    const {qc, open, stale} = setup();
    open(5, '10');
    qc.setQueryData(['card', 6], {card: {rev: '1'}}); // cached, but no panel on screen
    refreshOpenCards(qc, {cards: [{id: 6, rev: '2'} as never, {id: 7, rev: '3'} as never]});
    expect(stale(['card', 5])).toBe(false);
    expect(stale(['card', 6])).toBe(false);
  });
  it('re-reads an open card that was removed, and every open card after a delta too big to list', () => {
    const {qc, open, stale} = setup();
    open(5, '10');
    refreshOpenCards(qc, {cards: [], removed: [5]});
    expect(stale(['card', 5])).toBe(true);
    const second = setup();
    second.open(8, '1');
    refreshOpenCards(second.qc, null);
    expect(second.stale(['card', 8])).toBe(true);
  });
});
