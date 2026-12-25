import {existsSync, readFileSync} from 'node:fs';

import {describe, expect, it} from 'vitest';

import {app} from '../src/server/app';
import {LIVE_EVENTS} from '../src/lib/live-channels';

/**
 * Chat was removed on 2026-12-25 (code, routes, tables: migration 20261225100000_drop_chat). This keeps it removed:
 * no chat route is mounted, the old /app/chat address only redirects, and nothing is left of its modules.
 */
describe('chat is removed', () => {
  it('mounts no chat, conversation or message route', () => {
    const paths = app.routes.filter(r => r.method !== 'ALL').map(r => `${r.method} ${r.path}`);
    expect(paths.filter(p => /\/(chat|conversations?|messages)(\/|$)|chat-people|\/cards\/refs|members\/search/.test(p))).toEqual([]);
  });

  it('sends an old /app/chat link to the boards', () => {
    const routes = readFileSync('src/app/routes.tsx', 'utf8');
    expect(routes).toMatch(/path: '\/chat',\s*beforeLoad: \(\) => \{\s*throw redirect\(\{to: '\/boards', replace: true\}\);/);
  });

  it('has no chat modules, nav entry, shortcut or live event left', () => {
    for (const path of ['src/app/chat', 'src/server/routes/chat.ts', 'src/server/routes/chat-extras.ts', 'src/server/routes/chat-files.ts', 'src/server/general-channel.ts']) {
      expect(existsSync(path), path).toBe(false);
    }
    expect(readFileSync('src/app/shell.tsx', 'utf8')).not.toMatch(/['"]\/chat['"]/);
    expect(readFileSync('src/app/shortcuts.tsx', 'utf8')).not.toMatch(/['"]\/chat['"]/);
    expect(Object.keys(LIVE_EVENTS).sort()).toEqual(['board', 'notification']);
  });

  it('has no chat strings left in the catalogs except the old audit log actions', () => {
    const en = JSON.parse(readFileSync('src/i18n/messages/en.json', 'utf8')) as Record<string, string>;
    expect(Object.keys(en).filter(k => /chat|conversation|message_mention/i.test(k))).toEqual(['audit.action.chat.channel_created', 'audit.action.chat.message_deleted']);
  });
});
