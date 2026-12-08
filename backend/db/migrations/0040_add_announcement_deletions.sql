CREATE TABLE `announcement_deletions` (
	`id` text PRIMARY KEY NOT NULL,
	`message_id` text NOT NULL,
	`deleted_by` text NOT NULL,
	`reason` text NOT NULL,
	`deleted_at` text NOT NULL,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`deleted_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "announcement_deletions_reason_length_check" CHECK(length("announcement_deletions"."reason") between 1 and 500)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `announcement_deletions_message_id_unique` ON `announcement_deletions` (`message_id`);