-- Stvarna OLX kategorija objavljenog oglasa. Artikli iste interne kategorije
-- mogu ići na različita odredišta, pa categories.olx_category_id nije dovoljan.
alter table public.listings
  add column if not exists olx_category_id integer;

comment on column public.listings.olx_category_id is
  'OLX kategorija u kojoj oglas stoji; null dok nije poznata.';

notify pgrst, 'reload schema';
