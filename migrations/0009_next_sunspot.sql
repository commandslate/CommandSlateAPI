CREATE TABLE `voicePreference` (
	`userId` text PRIMARY KEY NOT NULL,
	`voiceId` text NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL
);
