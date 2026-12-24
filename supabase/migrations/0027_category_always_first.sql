-- Kategorije koje se provjeravaju na početku svake objave, prije onih koje se
-- vrte redom. Redoslijed unutar obje grupe i dalje određuje priority.
alter table public.profile_category_priority
  add column if not exists always_first boolean not null default false;

notify pgrst, 'reload schema';
