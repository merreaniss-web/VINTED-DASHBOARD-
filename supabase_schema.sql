-- VINTED BUSINESS 2.0 — Supabase schema
-- Exécuter ce script dans Supabase > SQL Editor avec le rôle postgres.
-- Après création des comptes d'accès, ajouter les deux membres selon le guide README.md.

create extension if not exists pgcrypto;

create table if not exists public.vbd_workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null default 'Vinted Business',
  created_at timestamptz not null default now()
);

create table if not exists public.vbd_workspace_members (
  workspace_id uuid not null references public.vbd_workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'member' check (role in ('owner', 'member')),
  created_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);

create or replace function public.is_vbd_member(target_workspace uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.vbd_workspace_members m
    where m.workspace_id = target_workspace
      and m.user_id = auth.uid()
  );
$$;

revoke all on function public.is_vbd_member(uuid) from public;
grant execute on function public.is_vbd_member(uuid) to authenticated;

grant select on public.vbd_workspaces to authenticated;
grant select on public.vbd_workspace_members to authenticated;

create table if not exists public.vbd_sync_records (
  workspace_id uuid not null references public.vbd_workspaces(id) on delete cascade,
  collection text not null check (collection in ('items', 'sales', 'orders', 'labels', 'expenses', 'settings')),
  record_id text not null,
  payload jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null,
  deleted_at timestamptz,
  primary key (workspace_id, collection, record_id)
);

grant select, insert, update on public.vbd_sync_records to authenticated;

create index if not exists vbd_sync_records_workspace_updated_idx
  on public.vbd_sync_records (workspace_id, updated_at desc);

alter table public.vbd_workspaces enable row level security;
alter table public.vbd_workspace_members enable row level security;
alter table public.vbd_sync_records enable row level security;
alter table public.vbd_sync_records replica identity full;

drop policy if exists "VBD members can read their workspace" on public.vbd_workspaces;
create policy "VBD members can read their workspace"
  on public.vbd_workspaces for select to authenticated
  using (public.is_vbd_member(id));

drop policy if exists "VBD members can read their membership" on public.vbd_workspace_members;
create policy "VBD members can read their membership"
  on public.vbd_workspace_members for select to authenticated
  using (user_id = auth.uid());

drop policy if exists "VBD members can read records" on public.vbd_sync_records;
create policy "VBD members can read records"
  on public.vbd_sync_records for select to authenticated
  using (public.is_vbd_member(workspace_id));

drop policy if exists "VBD members can create records" on public.vbd_sync_records;
create policy "VBD members can create records"
  on public.vbd_sync_records for insert to authenticated
  with check (public.is_vbd_member(workspace_id) and updated_by = auth.uid());

drop policy if exists "VBD members can update records" on public.vbd_sync_records;
create policy "VBD members can update records"
  on public.vbd_sync_records for update to authenticated
  using (public.is_vbd_member(workspace_id))
  with check (public.is_vbd_member(workspace_id) and updated_by = auth.uid());

-- Pièces jointes : bucket privé, accès limité aux membres du workspace indiqué
-- dans le premier dossier du chemin (workspace_uuid/collection/fichier.ext).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('vbd-assets', 'vbd-assets', false, 26214400, array['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
on conflict (id) do update set public = false, file_size_limit = 26214400,
  allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];

drop policy if exists "VBD members can read workspace assets" on storage.objects;
create policy "VBD members can read workspace assets"
  on storage.objects for select to authenticated
  using (bucket_id = 'vbd-assets' and public.is_vbd_member((storage.foldername(name))[1]::uuid));

drop policy if exists "VBD members can upload workspace assets" on storage.objects;
create policy "VBD members can upload workspace assets"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'vbd-assets' and public.is_vbd_member((storage.foldername(name))[1]::uuid));

drop policy if exists "VBD members can update workspace assets" on storage.objects;
create policy "VBD members can update workspace assets"
  on storage.objects for update to authenticated
  using (bucket_id = 'vbd-assets' and public.is_vbd_member((storage.foldername(name))[1]::uuid))
  with check (bucket_id = 'vbd-assets' and public.is_vbd_member((storage.foldername(name))[1]::uuid));

drop policy if exists "VBD members can delete workspace assets" on storage.objects;
create policy "VBD members can delete workspace assets"
  on storage.objects for delete to authenticated
  using (bucket_id = 'vbd-assets' and public.is_vbd_member((storage.foldername(name))[1]::uuid));

-- Activer la diffusion des changements en temps réel.
do $$
begin
  alter publication supabase_realtime add table public.vbd_sync_records;
exception when duplicate_object then
  null;
end $$;
