-- 0004: milestone 2: job priorities and the columns Claude Code capture needs.
-- Existing jobs keep working: they are embed jobs, which have priority 10.
-- Claim order is priority (high first), then run_after, then id.
alter table job add column priority integer not null default 10;
create index job_claim on job (status, priority desc, run_after);

-- source_path: the transcript Claude Code wrote (outside the data folder).
-- transcript_bytes: size of the stored copy's source at the last capture; copy again when the source grows.
-- summarized_bytes: how far the last summary reached, so a continued session is summarized from there.
-- last_activity_at: last transcript write; a session is finished after 2 h without one.
alter table session add column source_path text;
alter table session add column transcript_bytes integer not null default 0;
alter table session add column summarized_bytes integer not null default 0;
alter table session add column last_activity_at text;
