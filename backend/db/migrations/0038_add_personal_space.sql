CREATE TABLE `personal_folders` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`name_key` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "personal_folders_name_check" CHECK(length("personal_folders"."name") between 1 and 50)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `personal_folders_user_name_unique` ON `personal_folders` (`user_id`,`name_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `personal_folders_id_user_unique` ON `personal_folders` (`id`,`user_id`);--> statement-breakpoint
CREATE TABLE `personal_items` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`target_type` text NOT NULL,
	`target_id` text NOT NULL,
	`access_room_id` text NOT NULL,
	`folder_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`folder_id`,`user_id`) REFERENCES `personal_folders`(`id`,`user_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "personal_items_target_type_check" CHECK("personal_items"."target_type" in ('channel', 'file', 'message', 'case', 'dm'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `personal_items_user_target_unique` ON `personal_items` (`user_id`,`target_type`,`target_id`);--> statement-breakpoint
CREATE INDEX `personal_items_user_folder_id_idx` ON `personal_items` (`user_id`,`folder_id`,`id`);