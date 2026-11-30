-- Jednokratni backfill poruka, pa inkrementalno sve što fali.
alter table conversations
  add column if not exists messages_history_complete boolean not null default false,
  add column if not exists messages_backfill_page integer not null default 1;

create index if not exists idx_conversations_history_pending
  on conversations (profile_id, last_message_at desc)
  where is_system = false and messages_history_complete = false;
