-- Kad artikal bez specifikacija dobije specifikacije iz feeda, njegovi oglasi
-- ponovo čekaju dopunu opisa i atributa (refresh-content).
create or replace function public.queue_content_refresh()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  update listings
  set content_synced_at = null
  where product_id = new.id and content_synced_at is not null;
  return null;
end;
$$;

drop trigger if exists products_specs_arrived on public.products;
create trigger products_specs_arrived
  after update of specs on public.products
  for each row
  when (coalesce(old.specs, '{}'::jsonb) = '{}'::jsonb
        and coalesce(new.specs, '{}'::jsonb) <> '{}'::jsonb)
  execute function public.queue_content_refresh();
