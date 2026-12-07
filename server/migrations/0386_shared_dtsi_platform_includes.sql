alter table public.shared_dtsi_drafts
  add column platform_includes jsonb not null default '[]'::jsonb
  check (jsonb_typeof(platform_includes) = 'array' and jsonb_array_length(platform_includes) <= 4096);
