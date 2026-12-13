CREATE TABLE `planSubscription` (
	`id` text PRIMARY KEY NOT NULL,
	`userId` text NOT NULL,
	`plan` text NOT NULL,
	`status` text NOT NULL,
	`billingInterval` text,
	`priceId` text,
	`customerId` text,
	`currentPeriodStart` integer,
	`currentPeriodEnd` integer,
	`cancelAt` integer,
	`canceledAt` integer,
	`startedAt` integer,
	`providerUpdatedAt` integer NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `planSubscription_userId_idx` ON `planSubscription` (`userId`);--> statement-breakpoint
CREATE TABLE `voiceAllowance` (
	`userId` text NOT NULL,
	`periodStart` integer NOT NULL,
	`periodEnd` integer NOT NULL,
	`minutes` integer NOT NULL,
	`grantedMicros` integer NOT NULL,
	`usedMicros` integer DEFAULT 0 NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `voiceAllowance_userId_periodStart_uq` ON `voiceAllowance` (`userId`,`periodStart`);