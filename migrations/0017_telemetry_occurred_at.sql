DROP INDEX `telemetryEvent_receivedAt_idx`;--> statement-breakpoint
DROP INDEX `telemetryEvent_name_receivedAt_idx`;--> statement-breakpoint
DROP INDEX `telemetryEvent_installId_receivedAt_idx`;--> statement-breakpoint
DROP INDEX `telemetryEvent_machineId_receivedAt_idx`;--> statement-breakpoint
DROP INDEX `telemetryEvent_accountId_receivedAt_idx`;--> statement-breakpoint
ALTER TABLE `telemetryEvent` ADD `occurredAt` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE `telemetryEvent` SET `occurredAt` = MAX(MIN(`clientTimestamp`, `receivedAt`), `receivedAt` - 259200);--> statement-breakpoint
CREATE INDEX `telemetryEvent_occurredAt_idx` ON `telemetryEvent` (`occurredAt`);--> statement-breakpoint
CREATE INDEX `telemetryEvent_name_occurredAt_idx` ON `telemetryEvent` (`name`,`occurredAt`);--> statement-breakpoint
CREATE INDEX `telemetryEvent_installId_occurredAt_idx` ON `telemetryEvent` (`installId`,`occurredAt`);--> statement-breakpoint
CREATE INDEX `telemetryEvent_machineId_occurredAt_idx` ON `telemetryEvent` (`machineId`,`occurredAt`);--> statement-breakpoint
CREATE INDEX `telemetryEvent_accountId_occurredAt_idx` ON `telemetryEvent` (`accountId`,`occurredAt`);