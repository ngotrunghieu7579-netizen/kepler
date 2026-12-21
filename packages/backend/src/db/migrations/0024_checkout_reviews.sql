-- Only schedule the data pass here. Its queries must run against the final schema,
-- including when a later application upgrades a database older than version 24.
insert or ignore into meta(key,value) values ('checkout_reviews_pending','1');
