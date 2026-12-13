CREATE TABLE `voiceUsage` (
	`id` text PRIMARY KEY NOT NULL,
	`userId` text NOT NULL,
	`period` text NOT NULL,
	`requests` integer DEFAULT 0 NOT NULL,
	`inputTokens` integer DEFAULT 0 NOT NULL,
	`outputTokens` integer DEFAULT 0 NOT NULL,
	`audioMs` integer DEFAULT 0 NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `voiceUsage_userId_period_uq` ON `voiceUsage` (`userId`,`period`);--> statement-breakpoint
CREATE INDEX `voiceUsage_period_idx` ON `voiceUsage` (`period`);