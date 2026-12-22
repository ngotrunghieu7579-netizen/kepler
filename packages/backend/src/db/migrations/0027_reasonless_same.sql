-- An AI reply could call unrelated memories 'same' without a reason, because the reply format had
-- no other word for them there (2026-12-22: 87 of 88). Only a suggestion nobody decided is cleared.
update conflict_judged set verdict='fine' where verdict='same' and exists(
  select 1 from conflict_review r where r.a=conflict_judged.a and r.b=conflict_judged.b
    and r.av=conflict_judged.av and r.bv=conflict_judged.bv
    and r.model='ai' and r.state='possible' and r.verdict='same' and r.point is null);
delete from conflict_review where model='ai' and state='possible' and verdict='same' and point is null;
