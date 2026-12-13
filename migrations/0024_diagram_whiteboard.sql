CREATE TABLE `diagramStroke` (
	`diagramId` text NOT NULL,
	`id` text NOT NULL,
	`points` text NOT NULL,
	`color` text,
	`width` real NOT NULL,
	`ord` integer NOT NULL,
	PRIMARY KEY(`diagramId`, `id`)
);
--> statement-breakpoint
ALTER TABLE `diagramNode` ADD `color` text;