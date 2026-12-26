CREATE TABLE `channel_composers` (
	`channel_id` text NOT NULL,
	`user_id` text NOT NULL,
	`tab_id` text NOT NULL,
	`seq` integer NOT NULL,
	`state` text NOT NULL,
	`reported_at_ms` integer NOT NULL,
	PRIMARY KEY(`channel_id`, `user_id`, `tab_id`),
	FOREIGN KEY (`channel_id`) REFERENCES `channels`(`room_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "channel_composers_seq_check" CHECK("channel_composers"."seq" >= 1),
	CONSTRAINT "channel_composers_state_check" CHECK("channel_composers"."state" in ('composing', 'ended'))
);
