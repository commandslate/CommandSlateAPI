CREATE TABLE `voiceCreditAccount` (
	`userId` text PRIMARY KEY NOT NULL,
	`balanceMicros` integer DEFAULT 0 NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `voiceCreditLedger` (
	`id` text PRIMARY KEY NOT NULL,
	`userId` text NOT NULL,
	`kind` text NOT NULL,
	`deltaMicros` integer NOT NULL,
	`balanceAfterMicros` integer NOT NULL,
	`actorUserId` text,
	`reason` text,
	`sessionId` text,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `voiceCreditLedger_userId_createdAt_idx` ON `voiceCreditLedger` (`userId`,`createdAt`);