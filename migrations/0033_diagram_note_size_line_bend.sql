ALTER TABLE `diagramLine` ADD `bend` real DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `diagramNote` ADD `size` text DEFAULT 'medium' NOT NULL;--> statement-breakpoint
ALTER TABLE `diagramNote` ADD `author` text;