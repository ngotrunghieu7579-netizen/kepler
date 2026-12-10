-- 0005: milestone 3: the space UI. Projects get a color ramp name instead of a color name,
-- an optional planet surface override, and a list of other projects whose pinned memories join
-- this project's briefing (JSON array of project ids).
-- Old colors map: sky -> slate-blue, sage -> sage, apricot -> dusty-rose, iris -> iris, rose -> mauve.
alter table project add column surface text;
alter table project add column brief_with text not null default '[]';

update project set color = case color
  when 'sky' then 'slate-blue'
  when 'sage' then 'sage'
  when 'apricot' then 'dusty-rose'
  when 'iris' then 'iris'
  when 'rose' then 'mauve'
  else 'slate-blue'
end;
