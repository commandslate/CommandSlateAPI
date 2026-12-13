CREATE TABLE `accountWorkspace` (
	`userId` text NOT NULL,
	`id` text NOT NULL,
	`name` text NOT NULL,
	`repos` text NOT NULL,
	`updatedAt` integer NOT NULL,
	`deletedAt` integer,
	PRIMARY KEY(`userId`, `id`)
);
