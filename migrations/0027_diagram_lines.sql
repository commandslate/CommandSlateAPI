CREATE TABLE `diagramLine` (
	`diagramId` text NOT NULL,
	`id` text NOT NULL,
	`fromEnd` text NOT NULL,
	`toEnd` text NOT NULL,
	`style` text NOT NULL,
	`arrow` text NOT NULL,
	`dashed` integer NOT NULL,
	`color` text,
	`width` real NOT NULL,
	`label` text,
	`ord` integer NOT NULL,
	PRIMARY KEY(`diagramId`, `id`)
);
