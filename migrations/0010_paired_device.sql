CREATE TABLE `pairedDevice` (
	`id` text PRIMARY KEY NOT NULL,
	`userId` text NOT NULL,
	`tokenHash` text NOT NULL,
	`previousTokenHash` text,
	`platform` text NOT NULL,
	`label` text NOT NULL,
	`pairedAt` integer NOT NULL,
	`expiresAt` integer NOT NULL,
	`lastSeenAt` integer,
	`revokedAt` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `pairedDevice_tokenHash_idx` ON `pairedDevice` (`tokenHash`);--> statement-breakpoint
CREATE INDEX `pairedDevice_previousTokenHash_idx` ON `pairedDevice` (`previousTokenHash`);--> statement-breakpoint
CREATE INDEX `pairedDevice_userId_idx` ON `pairedDevice` (`userId`);