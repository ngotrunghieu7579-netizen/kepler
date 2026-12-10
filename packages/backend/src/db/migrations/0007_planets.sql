-- 0007: the planet system. Basalt and Lichen leave the ramps (four cool ramps join: deep-ocean,
-- plum, moss, glacier), so a project on one of them moves to its nearest new one.
update project set color = case color
  when 'basalt' then 'deep-ocean'
  when 'lichen' then 'moss'
  else color
end;

-- Moons sit in rings by kind and planets on one orbit each, computed live: the stored UMAP layouts
-- of 0006 retire. A database that never had them (from 0005) passes through unharmed.
drop trigger if exists layout_run_change_insert;
drop trigger if exists layout_applied_change_insert;
drop trigger if exists layout_applied_change_update;
drop table if exists layout_moon;
drop table if exists layout_planet;
drop table if exists layout_run;
delete from meta where key in ('layout_applied_run', 'layout_refresh_requested');
delete from job where kind = 'layout';
