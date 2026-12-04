CREATE TABLE `avatar_cleanup_queue` (
	`storage_key` text PRIMARY KEY NOT NULL,
	`ready_at` text NOT NULL,
	`purge_failed_at` text,
	`attempts` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE INDEX `avatar_cleanup_queue_ready_at_idx` ON `avatar_cleanup_queue` (`ready_at`,`storage_key`);--> statement-breakpoint
ALTER TABLE `users` ADD `avatar_key` text;