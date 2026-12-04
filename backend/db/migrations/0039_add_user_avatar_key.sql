CREATE TABLE `avatar_cleanup_queue` (
	`storage_key` text PRIMARY KEY NOT NULL,
	`purge_failed_at` text NOT NULL,
	`attempts` integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE INDEX `avatar_cleanup_queue_failed_at_idx` ON `avatar_cleanup_queue` (`purge_failed_at`,`storage_key`);--> statement-breakpoint
ALTER TABLE `users` ADD `avatar_key` text;