CREATE TABLE `channel_close_calls` (
	`channel_id` text NOT NULL,
	`called_by` text NOT NULL,
	`wait_id` text NOT NULL,
	`expires_at_ms` integer NOT NULL,
	`stopped` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`channel_id`, `called_by`, `wait_id`),
	FOREIGN KEY (`channel_id`) REFERENCES `channels`(`room_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`called_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "channel_close_calls_stopped_check" CHECK("channel_close_calls"."stopped" in (0, 1))
);
