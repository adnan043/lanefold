Loaded Prisma config from prisma.config.ts.

-- DropForeignKey
ALTER TABLE "activity" DROP CONSTRAINT "activity_actor_id_fkey";

-- DropForeignKey
ALTER TABLE "attachments" DROP CONSTRAINT "attachments_uploaded_by_fkey";

-- DropForeignKey
ALTER TABLE "board_access_requests" DROP CONSTRAINT "board_access_requests_decided_by_fkey";

-- DropForeignKey
ALTER TABLE "board_access_requests" DROP CONSTRAINT "board_access_requests_user_id_fkey";

-- DropForeignKey
ALTER TABLE "board_members" DROP CONSTRAINT "board_members_user_id_fkey";

-- DropForeignKey
ALTER TABLE "board_removals" DROP CONSTRAINT "board_removals_user_id_fkey";

-- DropForeignKey
ALTER TABLE "board_stars" DROP CONSTRAINT "board_stars_user_id_fkey";

-- DropForeignKey
ALTER TABLE "boards" DROP CONSTRAINT "boards_created_by_fkey";

-- DropForeignKey
ALTER TABLE "card_members" DROP CONSTRAINT "card_members_user_id_fkey";

-- DropForeignKey
ALTER TABLE "card_watchers" DROP CONSTRAINT "card_watchers_user_id_fkey";

-- DropForeignKey
ALTER TABLE "cards" DROP CONSTRAINT "cards_created_by_fkey";

-- DropForeignKey
ALTER TABLE "checklist_items" DROP CONSTRAINT "checklist_items_assignee_id_fkey";

-- DropForeignKey
ALTER TABLE "comment_mentions" DROP CONSTRAINT "comment_mentions_user_id_fkey";

-- DropForeignKey
ALTER TABLE "comment_reactions" DROP CONSTRAINT "comment_reactions_user_id_fkey";

-- DropForeignKey
ALTER TABLE "comments" DROP CONSTRAINT "comments_author_id_fkey";

-- DropForeignKey
ALTER TABLE "conversation_members" DROP CONSTRAINT "conversation_members_user_id_fkey";

-- DropForeignKey
ALTER TABLE "conversations" DROP CONSTRAINT "conversations_created_by_fkey";

-- DropForeignKey
ALTER TABLE "due_reminders" DROP CONSTRAINT "due_reminders_user_id_fkey";

-- DropForeignKey
ALTER TABLE "item_due_reminders" DROP CONSTRAINT "item_due_reminders_user_id_fkey";

-- DropForeignKey
ALTER TABLE "memberships" DROP CONSTRAINT "memberships_user_id_fkey";

-- DropForeignKey
ALTER TABLE "message_mentions" DROP CONSTRAINT "message_mentions_user_id_fkey";

-- DropForeignKey
ALTER TABLE "message_reactions" DROP CONSTRAINT "message_reactions_user_id_fkey";

-- DropForeignKey
ALTER TABLE "messages" DROP CONSTRAINT "messages_sender_id_fkey";

-- DropForeignKey
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_actor_id_fkey";

-- DropForeignKey
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_user_id_fkey";

-- DropForeignKey
ALTER TABLE "orders" DROP CONSTRAINT "orders_user_id_fkey";

-- DropForeignKey
ALTER TABLE "saved_filters" DROP CONSTRAINT "saved_filters_user_id_fkey";

-- DropForeignKey
ALTER TABLE "stale_reminders" DROP CONSTRAINT "stale_reminders_user_id_fkey";

-- DropForeignKey
ALTER TABLE "time_entries" DROP CONSTRAINT "time_entries_user_id_fkey";

-- DropForeignKey
ALTER TABLE "time_timers" DROP CONSTRAINT "time_timers_user_id_fkey";

-- DropForeignKey
ALTER TABLE "user_profiles" DROP CONSTRAINT "user_profiles_user_id_fkey";

-- DropForeignKey
ALTER TABLE "workspace_invites" DROP CONSTRAINT "workspace_invites_created_by_fkey";

-- DropForeignKey
ALTER TABLE "workspace_join_links" DROP CONSTRAINT "workspace_join_links_created_by_fkey";

-- DropForeignKey
ALTER TABLE "workspace_members" DROP CONSTRAINT "workspace_members_user_id_fkey";

-- DropForeignKey
ALTER TABLE "workspace_removals" DROP CONSTRAINT "workspace_removals_user_id_fkey";

-- DropForeignKey
ALTER TABLE "workspaces" DROP CONSTRAINT "workspaces_created_by_fkey";

-- DropIndex
DROP INDEX "boards_name_trgm_idx";

-- DropIndex
DROP INDEX "cards_description_md_trgm_idx";

-- DropIndex
DROP INDEX "cards_title_trgm_idx";

-- DropIndex
DROP INDEX "users_name_trgm_idx";
