CREATE TABLE `channel_folder_items` (
	`channel_id` text PRIMARY KEY NOT NULL,
	`folder_id` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`channel_id`) REFERENCES `channels`(`room_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`folder_id`) REFERENCES `channel_folders`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `channel_folder_items_folder_id_idx` ON `channel_folder_items` (`folder_id`);--> statement-breakpoint
CREATE TABLE `channel_folders` (
	`id` text PRIMARY KEY NOT NULL,
	`department_id` text,
	`scope_key` text GENERATED ALWAYS AS (ifnull(department_id, '')) VIRTUAL NOT NULL,
	`name` text NOT NULL,
	`name_key` text NOT NULL,
	`sort_order` integer NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`created_by` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`department_id`) REFERENCES `departments`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "channel_folders_name_length_check" CHECK(length("channel_folders"."name") between 1 and 50)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `channel_folders_scope_name_unique` ON `channel_folders` (`scope_key`,`name_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `channel_folders_scope_order_unique` ON `channel_folders` (`scope_key`,`sort_order`);