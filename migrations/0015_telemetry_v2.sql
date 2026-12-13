ALTER TABLE `telemetryEvent` ADD `machineId` text;--> statement-breakpoint
ALTER TABLE `telemetryEvent` ADD `accountId` text;--> statement-breakpoint
ALTER TABLE `telemetryEvent` ADD `variant` text;--> statement-breakpoint
CREATE INDEX `telemetryEvent_machineId_receivedAt_idx` ON `telemetryEvent` (`machineId`,`receivedAt`);--> statement-breakpoint
CREATE INDEX `telemetryEvent_accountId_receivedAt_idx` ON `telemetryEvent` (`accountId`,`receivedAt`);