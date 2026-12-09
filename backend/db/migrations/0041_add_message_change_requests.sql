CREATE TABLE `message_change_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`message_id` text NOT NULL,
	`requested_by` text NOT NULL,
	`kind` text NOT NULL,
	`reason` text,
	`status` text NOT NULL,
	`created_at` text NOT NULL,
	`resolved_at` text,
	`closed_at` text,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`requested_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "message_change_requests_kind_check" CHECK("message_change_requests"."kind" IN ('edit', 'delete')),
	CONSTRAINT "message_change_requests_reason_check" CHECK("message_change_requests"."reason" IS NULL OR length("message_change_requests"."reason") BETWEEN 1 AND 500),
	CONSTRAINT "message_change_requests_status_check" CHECK("message_change_requests"."status" IN ('pending', 'resolved', 'void')),
	CONSTRAINT "message_change_requests_dates_check" CHECK(
      ("message_change_requests"."status" = 'pending' AND "message_change_requests"."resolved_at" IS NULL AND "message_change_requests"."closed_at" IS NULL)
      OR ("message_change_requests"."status" = 'resolved' AND "message_change_requests"."resolved_at" IS NOT NULL AND "message_change_requests"."closed_at" IS NULL)
      OR ("message_change_requests"."status" = 'void' AND "message_change_requests"."resolved_at" IS NULL AND "message_change_requests"."closed_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `message_change_requests_pending_unique` ON `message_change_requests` (`message_id`,`kind`) WHERE "message_change_requests"."status" = 'pending';--> statement-breakpoint
CREATE INDEX `message_change_requests_message_requester_idx` ON `message_change_requests` (`message_id`,`requested_by`);