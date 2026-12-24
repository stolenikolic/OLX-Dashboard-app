-- Kada su opis i atributi oglasa posljednji put usklađeni s feedom.
-- Null znači da oglas čeka jednokratnu dopunu (refresh-content).
alter table public.listings
  add column if not exists content_synced_at timestamptz;

create index if not exists idx_listings_content_pending
  on public.listings (profile_id, id)
  where content_synced_at is null and status = 'active';

notify pgrst, 'reload schema';
