CREATE TABLE `decision_share_receipts` (
	`sender_id` text NOT NULL,
	`operation_key` text NOT NULL,
	`message_id` text NOT NULL,
	`body_digest` text NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`sender_id`, `operation_key`),
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `decision_share_receipts_message_id_unique` ON `decision_share_receipts` (`message_id`);