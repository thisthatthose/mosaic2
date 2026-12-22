-- Supabase SQL Editor에서 한 번만 실행하세요.
create table if not exists public.mosaic_folders (
  id text primary key,
  name text unique not null,
  created_at timestamptz default now()
);

create table if not exists public.mosaic_items (
  id text primary key,
  url text default '',
  image_url text default '',
  title text default '',
  folder text default 'TUCSON',
  tags jsonb default '[]'::jsonb,
  created_at bigint not null
);

alter table public.mosaic_folders enable row level security;
alter table public.mosaic_items enable row level security;

create policy "mosaic_folders_all" on public.mosaic_folders
  for all using (true) with check (true);

create policy "mosaic_items_all" on public.mosaic_items
  for all using (true) with check (true);

-- Storage 버킷 (대시보드 Storage에서 'mosaic-images' Public 버킷 생성 후 아래 정책 적용)
-- insert/select/update/delete 정책은 필요에 따라 인증/공개 범위로 조정하세요.
