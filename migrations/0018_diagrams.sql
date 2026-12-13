CREATE TABLE `diagram` (
	`id` text PRIMARY KEY NOT NULL,
	`userId` text NOT NULL,
	`workspace` text NOT NULL,
	`name` text NOT NULL,
	`version` integer NOT NULL,
	`bytes` integer NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	`deletedAt` integer
);
--> statement-breakpoint
CREATE INDEX `diagram_userId_workspace_idx` ON `diagram` (`userId`,`workspace`);--> statement-breakpoint
CREATE TABLE `diagramClip` (
	`diagramId` text NOT NULL,
	`id` text NOT NULL,
	`x` real NOT NULL,
	`y` real NOT NULL,
	`ord` integer NOT NULL,
	PRIMARY KEY(`diagramId`, `id`)
);
--> statement-breakpoint
CREATE TABLE `diagramNode` (
	`diagramId` text NOT NULL,
	`id` text NOT NULL,
	`parentId` text,
	`catalogId` text,
	`name` text NOT NULL,
	`versionPin` text,
	`hosting` text,
	`notes` text,
	`links` text NOT NULL,
	`icon` text,
	`x` real NOT NULL,
	`y` real NOT NULL,
	`width` real NOT NULL,
	`height` real NOT NULL,
	`ord` integer NOT NULL,
	PRIMARY KEY(`diagramId`, `id`)
);
--> statement-breakpoint
CREATE TABLE `diagramNote` (
	`diagramId` text NOT NULL,
	`id` text NOT NULL,
	`text` text NOT NULL,
	`pinKind` text,
	`pinId` text,
	`x` real NOT NULL,
	`y` real NOT NULL,
	`color` text,
	`ord` integer NOT NULL,
	PRIMARY KEY(`diagramId`, `id`)
);
--> statement-breakpoint
CREATE TABLE `diagramPort` (
	`diagramId` text NOT NULL,
	`nodeId` text NOT NULL,
	`id` text NOT NULL,
	`name` text,
	`side` text NOT NULL,
	`offset` real NOT NULL,
	`direction` text NOT NULL,
	`type` text,
	`number` integer,
	`ord` integer NOT NULL,
	PRIMARY KEY(`diagramId`, `nodeId`, `id`)
);
--> statement-breakpoint
CREATE TABLE `diagramVersion` (
	`diagramId` text NOT NULL,
	`version` integer NOT NULL,
	`name` text NOT NULL,
	`snapshot` text NOT NULL,
	`bytes` integer NOT NULL,
	`reason` text NOT NULL,
	`createdAt` integer NOT NULL,
	PRIMARY KEY(`diagramId`, `version`)
);
--> statement-breakpoint
CREATE TABLE `diagramWalk` (
	`id` text PRIMARY KEY NOT NULL,
	`diagramId` text NOT NULL,
	`userId` text NOT NULL,
	`name` text NOT NULL,
	`createdBy` text NOT NULL,
	`diagramVersion` integer NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `diagramWalk_diagramId_idx` ON `diagramWalk` (`diagramId`);--> statement-breakpoint
CREATE TABLE `diagramWalkStep` (
	`walkId` text NOT NULL,
	`idx` integer NOT NULL,
	`nodeId` text NOT NULL,
	`action` text NOT NULL,
	`wireId` text,
	`offBlueprint` integer NOT NULL,
	`offBlueprintNote` text,
	PRIMARY KEY(`walkId`, `idx`)
);
--> statement-breakpoint
CREATE TABLE `diagramWire` (
	`diagramId` text NOT NULL,
	`id` text NOT NULL,
	`fromNodeId` text NOT NULL,
	`fromPortId` text NOT NULL,
	`toNodeId` text NOT NULL,
	`toPortId` text NOT NULL,
	`protocol` text NOT NULL,
	`client` text,
	`mode` text NOT NULL,
	`auth` text,
	`configKey` text,
	`note` text,
	`color` text,
	`clipIds` text NOT NULL,
	`ord` integer NOT NULL,
	PRIMARY KEY(`diagramId`, `id`)
);
--> statement-breakpoint
CREATE TABLE `stackCatalogEntry` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`aliases` text NOT NULL,
	`category` text NOT NULL,
	`icon` text,
	`ports` text NOT NULL,
	`dockerImage` text,
	`versions` text NOT NULL,
	`hosting` text NOT NULL,
	`connections` text NOT NULL,
	`docsUrl` text,
	`status` text NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	`updatedBy` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `stackCatalogEntry_status_idx` ON `stackCatalogEntry` (`status`);--> statement-breakpoint
CREATE TABLE `stackCatalogRequest` (
	`id` text PRIMARY KEY NOT NULL,
	`userId` text NOT NULL,
	`name` text NOT NULL,
	`note` text,
	`status` text NOT NULL,
	`resolution` text,
	`catalogId` text,
	`createdAt` integer NOT NULL,
	`closedAt` integer,
	`closedBy` text
);
--> statement-breakpoint
CREATE INDEX `stackCatalogRequest_status_createdAt_idx` ON `stackCatalogRequest` (`status`,`createdAt`);--> statement-breakpoint
CREATE INDEX `stackCatalogRequest_userId_idx` ON `stackCatalogRequest` (`userId`);