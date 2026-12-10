CREATE TABLE `attachment_storage_operations` (
	`storage_key` text PRIMARY KEY NOT NULL,
	`room_id` text NOT NULL,
	`state` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT "attachment_storage_operations_state_check" CHECK("attachment_storage_operations"."state" IN ('uploading', 'cleanup'))
);
--> statement-breakpoint
CREATE INDEX `attachment_storage_operations_room_idx` ON `attachment_storage_operations` (`room_id`,`state`,`storage_key`);--> statement-breakpoint
CREATE INDEX `attachment_storage_operations_cleanup_idx` ON `attachment_storage_operations` (`state`,`created_at`,`storage_key`);--> statement-breakpoint
CREATE TABLE `channel_purge_viewers` (
	`room_id` text NOT NULL,
	`user_id` text NOT NULL,
	PRIMARY KEY(`room_id`, `user_id`),
	FOREIGN KEY (`room_id`) REFERENCES `channel_purges`(`room_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `channel_purges` (
	`room_id` text PRIMARY KEY NOT NULL,
	`request_id` text NOT NULL,
	`visibility` text NOT NULL,
	`requested_by` text NOT NULL,
	`requested_at` text NOT NULL,
	`completed_at` text,
	`lease_until` text,
	`lease_token` text,
	`last_attempted_at` text,
	`guard_room_id` text,
	`guard_archived_at` text,
	FOREIGN KEY (`requested_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`guard_room_id`,`guard_archived_at`) REFERENCES `channels`(`room_id`,`deleted_at`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "channel_purges_visibility_check" CHECK("channel_purges"."visibility" IN ('public', 'private')),
	CONSTRAINT "channel_purges_guard_check" CHECK(
      ("channel_purges"."guard_room_id" IS NULL AND "channel_purges"."guard_archived_at" IS NULL)
      OR ("channel_purges"."guard_room_id" IS NOT NULL AND "channel_purges"."guard_room_id" = "channel_purges"."room_id" AND "channel_purges"."guard_archived_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `channel_purges_request_id_unique` ON `channel_purges` (`request_id`);--> statement-breakpoint
CREATE INDEX `channel_purges_archive_guard_idx` ON `channel_purges` (`guard_room_id`,`guard_archived_at`);--> statement-breakpoint
CREATE INDEX `channel_purges_unfinished_idx` ON `channel_purges` (`last_attempted_at`,`requested_at`,`room_id`) WHERE "channel_purges"."completed_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `channels_archive_guard_unique` ON `channels` (`room_id`,`deleted_at`);--> statement-breakpoint
CREATE INDEX `thread_read_positions_parent_message_id_idx` ON `thread_read_positions` (`parent_message_id`);