ALTER TABLE `voiceUsage` ADD `cachedInputTokens` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `voiceUsage` ADD `connectedMs` integer DEFAULT 0 NOT NULL;