DROP INDEX `telemetryEvent_installId_idx`;--> statement-breakpoint
CREATE INDEX `telemetryEvent_installId_receivedAt_idx` ON `telemetryEvent` (`installId`,`receivedAt`);