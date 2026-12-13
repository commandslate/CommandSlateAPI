ALTER TABLE `voiceCreditLedger` ADD `packId` text;--> statement-breakpoint
ALTER TABLE `voiceCreditLedger` ADD `provider` text;--> statement-breakpoint
ALTER TABLE `voiceCreditLedger` ADD `externalPaymentId` text;--> statement-breakpoint
CREATE UNIQUE INDEX `voiceCreditLedger_provider_externalPaymentId_uq` ON `voiceCreditLedger` (`provider`,`externalPaymentId`);