CREATE TABLE `feedback` (
	`id` text PRIMARY KEY NOT NULL,
	`type` text NOT NULL,
	`subject` text,
	`message` text NOT NULL,
	`status` text DEFAULT 'new' NOT NULL,
	`userId` text,
	`email` text,
	`appVersion` text,
	`platform` text,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `feedback_status_createdAt_idx` ON `feedback` (`status`,`createdAt`);--> statement-breakpoint
CREATE INDEX `feedback_createdAt_idx` ON `feedback` (`createdAt`);--> statement-breakpoint
CREATE INDEX `feedback_type_idx` ON `feedback` (`type`);--> statement-breakpoint
CREATE TABLE `telemetryEvent` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`installId` text NOT NULL,
	`appVersion` text,
	`platform` text,
	`osVersion` text,
	`clientTimestamp` integer NOT NULL,
	`receivedAt` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `telemetryEvent_receivedAt_idx` ON `telemetryEvent` (`receivedAt`);--> statement-breakpoint
CREATE INDEX `telemetryEvent_name_receivedAt_idx` ON `telemetryEvent` (`name`,`receivedAt`);--> statement-breakpoint
CREATE INDEX `telemetryEvent_installId_idx` ON `telemetryEvent` (`installId`);