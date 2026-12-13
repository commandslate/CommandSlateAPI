CREATE TABLE `contactEnquiry` (
	`id` text PRIMARY KEY NOT NULL,
	`topic` text NOT NULL,
	`name` text NOT NULL,
	`email` text NOT NULL,
	`company` text,
	`teamSize` text,
	`message` text NOT NULL,
	`page` text,
	`locale` text,
	`status` text DEFAULT 'new' NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `contactEnquiry_status_createdAt_idx` ON `contactEnquiry` (`status`,`createdAt`);--> statement-breakpoint
CREATE INDEX `contactEnquiry_createdAt_idx` ON `contactEnquiry` (`createdAt`);--> statement-breakpoint
CREATE INDEX `contactEnquiry_topic_idx` ON `contactEnquiry` (`topic`);