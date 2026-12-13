CREATE TABLE `voiceActiveCall` (
	`userId` text PRIMARY KEY NOT NULL,
	`sessionId` text NOT NULL,
	`mintedAt` integer NOT NULL,
	`acceptedAt` integer,
	`heartbeatAt` integer NOT NULL
);
