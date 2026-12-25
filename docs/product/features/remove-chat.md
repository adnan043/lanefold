# Chat removed (2026-12-25)

Why: the owner decided Lanefold does not need chat for now ("no need to chat interface or chat option currently,
so remove chat interface and module"). Decisions, asked and answered on 2026-12-25:

| # | Question | Answer |
|---|---|---|
| 1 | How deep | **Everything, drop the tables**: the code, the routes and the database tables go. Chat data is deleted |
| 2 | Public website | **Remove the chat promises**: home, features, about, pricing, privacy, terms and the blog no longer offer chat; the post "Kanban and chat in one place" is taken down and its address redirects to `/blog/` |

## What is gone

- **App** (`/app`): the Chat screen and its nav, dock and palette entries, the `g c` shortcut, the board header's Chat
  button and board chat panel, the unread chat badge, chat drafts. `/app/chat` (an old bookmark or email link) redirects
  to `/app/boards`.
- **Site API**: every route of `routes/chat.ts`, `chat-extras.ts` and `chat-files.ts` (`/chat/*`, `/conversations/*`,
  `/messages/*`, `/boards/:id/conversation`, `/workspaces/:id/conversations`, `/workspaces/:id/chat-people`, and the two
  chat-only helpers `/workspaces/:id/members/search` and `/cards/refs`). They answer 404 now
  (`tests/integration/authz-gaps.test.ts`, `tests/chat-removed.test.ts`).
- **Realtime**: the workspace chat channels (`private-ws.<ws>.open.chat`, `.admin.chat`) and the `chat.moved` event. Board
  and notification events are unchanged.
- **Notifications**: the `message_mention` kind (in the bell, the morning digest and notification emails).
- **Account**: the data export no longer has `messages`, `conversations` or `messageReactions`; the delete-account
  preflight no longer counts messages.
- **Database** (migration `20261225100000_drop_chat`): files sent in chat are deleted first (the existing triggers give
  the bytes back and queue the stored files for deletion), then chat notifications, `notifications.conversation_id`,
  `attachments.message_id` and the tables `conversations`, `conversation_members`, `messages`, `message_reactions`,
  `message_mentions`, `message_card_refs`. `lanefold_before_user_delete()` is the previous version without its three
  chat lines. `attachments_unsent_idx` is made again without `message_id`, `CONCURRENTLY`, in
  `20261225100100_attachments_unsent_idx` (the daily sweep of unused uploads reads it).
- **Catalogs**: about 154 chat strings in each of the 20 languages. The comment box's strings moved from `chat.*` to
  `cd.*` (`cd.react`, `cd.reactions`, `cd.reactionLabel`, `cd.mentionList`, `cd.suggestionsHint`); the members screen
  uses `cd.deletedUser`.

## What stays

- **Card comments**, with @mentions, emoji reactions and files: this is where the discussion about a card lives now.
- The workspace **audit log** keeps its old chat events (`chat.channel_created`, `chat.message_deleted`), shown
  without a channel name, and their two labels in the catalogs. `audit_events_meta_workspace_id_idx` is unchanged.
- Board background uploads (attachments with no card) and the daily sweep of unused uploads.

## Before publishing

- The migration deletes every chat message, DM and chat file on the live database. It cannot be undone except by
  restoring a backup.
- The privacy policy says so (Retention: "Chat"), dated 25 December 2026.
