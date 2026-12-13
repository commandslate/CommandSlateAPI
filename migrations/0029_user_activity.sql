CREATE TABLE `userActivity` (
	`userId` text PRIMARY KEY NOT NULL,
	`email` text,
	`firstSeenAt` integer NOT NULL,
	`lastSeenAt` integer NOT NULL,
	`loginCount` integer DEFAULT 0 NOT NULL,
	`lastLoginAt` integer
);
--> statement-breakpoint
CREATE INDEX `userActivity_lastSeenAt_idx` ON `userActivity` (`lastSeenAt`);--> statement-breakpoint
CREATE INDEX `userActivity_email_idx` ON `userActivity` (`email`);--> statement-breakpoint
CREATE TABLE `userLogin` (
	`tokenHash` text PRIMARY KEY NOT NULL,
	`userId` text NOT NULL,
	`at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `userLogin_userId_at_idx` ON `userLogin` (`userId`,`at`);--> statement-breakpoint
-- Backfill: every account an older table already knows, so the console's
-- users list is not empty until each one signs in again. No email (no older
-- table holds one) and no logins (none were recorded); the first verified
-- request fills in the email and starts the count.
INSERT INTO `userActivity` (`userId`, `email`, `firstSeenAt`, `lastSeenAt`, `loginCount`, `lastLoginAt`)
SELECT `userId`, NULL, MIN(`firstAt`), MAX(`lastAt`), 0, NULL FROM (
	SELECT `userId`, `createdAt` AS `firstAt`, `updatedAt` AS `lastAt` FROM `voiceCreditAccount`
	UNION ALL SELECT `userId`, `createdAt`, `updatedAt` FROM `voiceUsage`
	UNION ALL SELECT `userId`, `createdAt`, `updatedAt` FROM `planSubscription`
	UNION ALL SELECT `userId`, `pairedAt`, COALESCE(`lastSeenAt`, `pairedAt`) FROM `pairedDevice`
) GROUP BY `userId`;
