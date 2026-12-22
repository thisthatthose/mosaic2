-- Supabase SQL Editor 에 전체를 붙여넣고 한 번 실행하세요.
create table public.folders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  created_at timestamptz not null default now(),
  unique (id, user_id),
  unique (user_id, name)
);

create table public.items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  folder_id uuid,
  kind text not null check (kind in ('image','link')),
  title text not null default '',
  source_url text check (source_url is null or source_url ~* '^https?://'),
  path text,
  thumb_path text,
  width int,
  height int,
  bytes bigint,
  hash text not null,
  created_at timestamptz not null default now(),
  unique (user_id, hash),
  foreign key (folder_id, user_id) references public.folders (id, user_id)
    on delete set null (folder_id)
);
create index items_recent on public.items (user_id, created_at desc);
create index items_folder on public.items (user_id, folder_id, created_at desc);

alter table public.folders enable row level security;
alter table public.items enable row level security;

create policy "own folders" on public.folders for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "own items" on public.items for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

grant select, insert, update, delete on public.folders, public.items to authenticated;

-- 비공개 저장소: 각 계정은 자기 폴더(uid/...)만 접근
insert into storage.buckets (id, name, public) values ('mosaic','mosaic',false);

create policy "own files" on storage.objects for all to authenticated
  using (bucket_id = 'mosaic' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'mosaic' and (storage.foldername(name))[1] = auth.uid()::text);

alter publication supabase_realtime add table public.folders, public.items;
