CREATE TABLE `adminAuditLog` (
	`id` text PRIMARY KEY NOT NULL,
	`actorUserId` text NOT NULL,
	`actorEmail` text NOT NULL,
	`action` text NOT NULL,
	`targetUserId` text,
	`targetRef` text,
	`idempotencyKey` text,
	`payload` text,
	`status` text NOT NULL,
	`result` text,
	`createdAt` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `adminAuditLog_createdAt_idx` ON `adminAuditLog` (`createdAt`);--> statement-breakpoint
CREATE INDEX `adminAuditLog_targetUserId_createdAt_idx` ON `adminAuditLog` (`targetUserId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `adminAuditLog_actorUserId_createdAt_idx` ON `adminAuditLog` (`actorUserId`,`createdAt`);--> statement-breakpoint
CREATE UNIQUE INDEX `adminAuditLog_actor_idempotencyKey_uq` ON `adminAuditLog` (`actorUserId`,`idempotencyKey`);--> statement-breakpoint
CREATE TABLE `paymentWebhookEvent` (
	`id` text PRIMARY KEY NOT NULL,
	`provider` text NOT NULL,
	`eventId` text,
	`eventType` text,
	`verdict` text NOT NULL,
	`reason` text,
	`outcome` text NOT NULL,
	`userId` text,
	`externalPaymentId` text,
	`externalAdjustmentId` text,
	`receivedAt` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `paymentWebhookEvent_receivedAt_idx` ON `paymentWebhookEvent` (`receivedAt`);--> statement-breakpoint
CREATE INDEX `paymentWebhookEvent_outcome_receivedAt_idx` ON `paymentWebhookEvent` (`outcome`,`receivedAt`);--> statement-breakpoint
CREATE INDEX `paymentWebhookEvent_userId_receivedAt_idx` ON `paymentWebhookEvent` (`userId`,`receivedAt`);