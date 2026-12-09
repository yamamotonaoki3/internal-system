CREATE TABLE `emergency_deletion_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`message_id` text NOT NULL,
	`requested_by` text NOT NULL,
	`reason` text NOT NULL,
	`status` text NOT NULL,
	`decided_by` text,
	`decided_at` text,
	`reject_reason` text,
	`closed_at` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`requested_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`decided_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "emergency_deletion_requests_reason_check" CHECK(length("emergency_deletion_requests"."reason") BETWEEN 1 AND 500),
	CONSTRAINT "emergency_deletion_requests_reject_reason_check" CHECK("emergency_deletion_requests"."reject_reason" IS NULL OR length("emergency_deletion_requests"."reject_reason") BETWEEN 1 AND 500),
	CONSTRAINT "emergency_deletion_requests_status_check" CHECK("emergency_deletion_requests"."status" IN ('pending', 'approved', 'rejected', 'cancelled', 'void')),
	CONSTRAINT "emergency_deletion_requests_dates_check" CHECK(
      ("emergency_deletion_requests"."status" = 'pending' AND "emergency_deletion_requests"."decided_by" IS NULL AND "emergency_deletion_requests"."decided_at" IS NULL
        AND "emergency_deletion_requests"."closed_at" IS NULL AND "emergency_deletion_requests"."reject_reason" IS NULL)
      OR ("emergency_deletion_requests"."status" IN ('approved', 'rejected') AND "emergency_deletion_requests"."decided_by" IS NOT NULL
        AND "emergency_deletion_requests"."decided_at" IS NOT NULL AND "emergency_deletion_requests"."closed_at" IS NULL
        AND ("emergency_deletion_requests"."status" = 'rejected' OR "emergency_deletion_requests"."reject_reason" IS NULL))
      OR ("emergency_deletion_requests"."status" IN ('cancelled', 'void') AND "emergency_deletion_requests"."decided_by" IS NULL
        AND "emergency_deletion_requests"."decided_at" IS NULL AND "emergency_deletion_requests"."closed_at" IS NOT NULL AND "emergency_deletion_requests"."reject_reason" IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `emergency_deletion_requests_pending_unique` ON `emergency_deletion_requests` (`message_id`) WHERE "emergency_deletion_requests"."status" = 'pending';--> statement-breakpoint
CREATE INDEX `emergency_deletion_requests_status_created_idx` ON `emergency_deletion_requests` (`status`,`created_at`,`id`);