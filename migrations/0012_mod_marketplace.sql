CREATE TABLE `modPackage` (
	`id` text PRIMARY KEY NOT NULL,
	`ownerUserId` text NOT NULL,
	`status` text NOT NULL,
	`suspendReason` text,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `modPackage_ownerUserId_idx` ON `modPackage` (`ownerUserId`);--> statement-breakpoint
CREATE TABLE `modVersion` (
	`id` text PRIMARY KEY NOT NULL,
	`modId` text NOT NULL,
	`version` text NOT NULL,
	`uploaderUserId` text NOT NULL,
	`status` text NOT NULL,
	`sha256` text NOT NULL,
	`size` integer NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`author` text,
	`apiVersion` integer NOT NULL,
	`capabilities` text NOT NULL,
	`files` text NOT NULL,
	`findings` text NOT NULL,
	`scan` text,
	`statement` text,
	`signature` text,
	`keyId` text,
	`reviewerUserId` text,
	`reason` text,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	`publishedAt` integer,
	`revokedAt` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `modVersion_modId_version_uq` ON `modVersion` (`modId`,`version`);--> statement-breakpoint
CREATE INDEX `modVersion_status_createdAt_idx` ON `modVersion` (`status`,`createdAt`);--> statement-breakpoint
CREATE INDEX `modVersion_uploaderUserId_idx` ON `modVersion` (`uploaderUserId`);