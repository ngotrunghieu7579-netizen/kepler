-- The state of a reference when a memory recorded it (enhanced memory), as JSON:
--   pr      {repo, number, state?, head?, title?, at}   (state, head and title filled later by a job)
--   commit  {sha, repo, at}
--   local   {size?, sha256?} once a large file is hashed
-- Null for managed files and URLs, whose own columns (sha256, locator) are the stamp.
alter table attachment add column recorded text;
