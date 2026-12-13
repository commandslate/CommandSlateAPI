ALTER TABLE `pairedDevice` ADD `tokenRotatedAt` integer;--> statement-breakpoint
ALTER TABLE `pairedDevice` ADD `currentTokenUsedAt` integer;--> statement-breakpoint
ALTER TABLE `pairedDevice` ADD `retryTokenHash` text;--> statement-breakpoint
ALTER TABLE `pairedDevice` ADD `retryParentHash` text;--> statement-breakpoint
CREATE INDEX `pairedDevice_retryTokenHash_idx` ON `pairedDevice` (`retryTokenHash`);