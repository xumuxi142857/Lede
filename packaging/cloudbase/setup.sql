-- Lede 0.10.0 | Tencent CloudBase PostgreSQL, Auth v3 / v4
-- Run in the PG SQL editor of a NEW, dedicated environment. Safe to re-run.
begin;

create table if not exists public.lede_papers (
    owner_id text not null default auth.uid()::text,
    digest text not null check (digest ~ '^[a-f0-9]{64}$'),
    revision uuid not null default gen_random_uuid(),
    reader_hash text not null check (reader_hash ~ '^[a-f0-9]{64}$'),
    pdf_bytes bigint not null check (pdf_bytes between 1 and 209715200),
    reader_bytes bigint not null check (reader_bytes between 1 and 209715200),
    title text not null check (length(title) <= 1024),
    created_at timestamptz not null default now(),
    primary key (owner_id, digest),
    unique (owner_id, digest, revision)
);
create table if not exists public.lede_events (
    seq bigint generated always as identity primary key,
    owner_id text not null default auth.uid()::text,
    digest text not null,
    revision uuid not null,
    batch text not null check (length(batch) between 10 and 160),
    payload text not null check (octet_length(payload) between 1 and 650000),
    foreign key (owner_id, digest, revision)
        references public.lede_papers(owner_id, digest, revision) on delete cascade,
    unique(owner_id, batch)
);
create index if not exists lede_events_by_account on public.lede_events(owner_id,seq);

-- Allocate event sequence numbers in commit order per account. Without this, two
-- simultaneous clients can advance a cursor past an earlier, still-open insert.
create or replace function public.lede_order_events()
returns trigger language plpgsql security invoker set search_path = pg_catalog as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text, 705));
  return null;
end;
$$;
revoke all on function public.lede_order_events() from public;
drop trigger if exists lede_event_order on public.lede_events;
create trigger lede_event_order before insert on public.lede_events
  for each statement execute function public.lede_order_events();

alter table public.lede_papers enable row level security;
alter table public.lede_events enable row level security;
revoke all on public.lede_papers,public.lede_events from public,anon,authenticated;
grant select, insert, delete on public.lede_papers to authenticated;
grant select, insert on public.lede_events to authenticated;
grant usage on sequence public.lede_events_seq_seq to authenticated;

drop policy if exists lede_own_papers on public.lede_papers;
create policy lede_own_papers on public.lede_papers for all to authenticated
  using (owner_id = (select auth.uid())::text) with check (owner_id = (select auth.uid())::text);
drop policy if exists lede_own_events on public.lede_events;
create policy lede_own_events on public.lede_events for all to authenticated
  using (owner_id = (select auth.uid())::text) with check (owner_id = (select auth.uid())::text);

-- Independent from the public release/download bucket.
insert into storage.buckets(id,name,public,file_size_limit)
  values ('lede-papers','lede-papers',false,209715200)
  on conflict (id) do update set public=false, file_size_limit=209715200;
drop policy if exists lede_private_files on storage.objects;
create policy lede_private_files on storage.objects for all to authenticated
  using (bucket_id='lede-papers' and split_part(name,'/',1)=(select auth.uid())::text)
  with check (bucket_id='lede-papers' and split_part(name,'/',1)=(select auth.uid())::text);
-- Existing permissive policies must not expose this bucket to guests or other accounts.
drop policy if exists lede_isolate_files on storage.objects;
create policy lede_isolate_files on storage.objects as restrictive for all to public
  using (bucket_id <> 'lede-papers' or split_part(name,'/',1)=(select auth.uid())::text)
  with check (bucket_id <> 'lede-papers' or split_part(name,'/',1)=(select auth.uid())::text);
drop policy if exists lede_bucket_read on storage.buckets;
create policy lede_bucket_read on storage.buckets for select to authenticated
  using (id='lede-papers');
notify pgrst, 'reload schema';
commit;

select 'Lede 0.10.0' as version, id, public as is_public,
       (select case when data_type='uuid' then 'v4' else 'v3' end
          from information_schema.columns
         where table_schema='auth' and table_name='users' and column_name='id') as auth_version
  from storage.buckets where id='lede-papers';
