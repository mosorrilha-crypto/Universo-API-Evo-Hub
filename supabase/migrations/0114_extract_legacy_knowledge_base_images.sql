-- Deploy the compatible image resolver first. Older servers cannot resolve the
-- short legacy-kb-* references produced by this migration.
-- Do not change archived documents. Existing base64 remains available losslessly
-- and is only fetched by the image resolver on demand after this migration.
create table if not exists public.knowledge_base_legacy_images (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  image_id text not null check (image_id ~ '^legacy-kb-[a-f0-9]{64}$'),
  mime_type text not null check (mime_type in ('image/jpeg', 'image/png', 'image/webp')),
  base64_data text not null check (length(base64_data) between 1 and 6990600),
  constraint knowledge_base_legacy_images_immutable_id check (
    image_id = 'legacy-kb-' || encode(sha256(convert_to(mime_type || ':' || base64_data, 'UTF8')), 'hex')
  ),
  primary key (tenant_id, image_id)
);
alter table public.knowledge_base_legacy_images enable row level security;
alter table public.knowledge_base_legacy_images force row level security;
revoke all on public.knowledge_base_legacy_images from public, anon, authenticated;
grant select, insert on public.knowledge_base_legacy_images to authenticated, service_role;

create policy kb_legacy_image_read on public.knowledge_base_legacy_images
  for select to authenticated
  using (tenant_id = (select public.current_runtime_tenant_id()));
create policy kb_legacy_image_insert on public.knowledge_base_legacy_images
  for insert to authenticated
  with check (
    tenant_id = (select public.current_runtime_tenant_id())
    and coalesce((select auth.jwt()) ->> 'app_role', '') in ('admin', 'saas_admin')
  );

create schema if not exists kb_media_internal;
revoke all on schema kb_media_internal from public, anon, authenticated;
grant usage on schema kb_media_internal to authenticated, service_role;

create function kb_media_internal.extract_images(value jsonb, owner_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog
as $$
declare
  result jsonb;
  item_key text;
  item_value jsonb;
  prefix text;
  old_value text;
  mime text;
  reference text;
begin
  case jsonb_typeof(value)
  when 'array' then
    select coalesce(jsonb_agg(kb_media_internal.extract_images(item, owner_id) order by position), '[]'::jsonb)
      into result from jsonb_array_elements(value) with ordinality as items(item, position);
  when 'object' then
    result := '{}'::jsonb;
    for item_key, item_value in select key, val from jsonb_each(value) as fields(key, val) loop
      result := result || jsonb_build_object(item_key, kb_media_internal.extract_images(item_value, owner_id));
    end loop;
    foreach prefix in array array['exampleImage', 'beforeImage', 'afterImage', 'image'] loop
      if jsonb_typeof(result -> (prefix || 'Base64')) is distinct from 'string' then continue; end if;
      old_value := result ->> (prefix || 'Base64');
      if old_value = '' then
        result := result - (prefix || 'Base64');
        continue;
      end if;
      mime := lower(coalesce(nullif(result ->> (prefix || 'MimeType'), ''), substring(old_value from '^data:([^;]+);base64,'), 'image/jpeg'));
      -- Values outside the old WhatsApp image contract stay unchanged for a
      -- manual check rather than making a legacy publication unavailable.
      if mime not in ('image/jpeg', 'image/png', 'image/webp') or length(old_value) > 6990600
          or old_value !~ '^(data:image/(jpeg|png|webp);base64,)?[A-Za-z0-9+/[:space:]]+={0,2}$'
          or replace(regexp_replace(old_value, '^data:[^;]+;base64,', ''), '=', '') !~ '[A-Za-z0-9+/]'
          then continue; end if;
      reference := 'legacy-kb-' || encode(sha256(convert_to(mime || ':' || old_value, 'UTF8')), 'hex');
      insert into public.knowledge_base_legacy_images(tenant_id, image_id, mime_type, base64_data)
        values (owner_id, reference, mime, old_value)
        on conflict (tenant_id, image_id) do nothing;
      -- Keep an existing Storage reference as the first choice, as before.
      if coalesce(result ->> (prefix || 'Id'), '') = '' then
        result := result || jsonb_build_object(prefix || 'Id', reference);
      end if;
      result := result - (prefix || 'Base64');
    end loop;
  else
    return value;
  end case;
  return result;
end
$$;
revoke all on function kb_media_internal.extract_images(jsonb, uuid) from public, anon;
grant execute on function kb_media_internal.extract_images(jsonb, uuid) to authenticated, service_role;

create function kb_media_internal.persist_knowledge_base_images() returns trigger
language plpgsql
security invoker
set search_path = pg_catalog
as $$
begin
  if new.document_type not in ('service_catalog', 'media_assets') or new.status not in ('published', 'draft') then
    return new;
  end if;
  new.data := kb_media_internal.extract_images(new.data, new.tenant_id);
  return new;
end
$$;
revoke all on function kb_media_internal.persist_knowledge_base_images() from public, anon;
grant execute on function kb_media_internal.persist_knowledge_base_images() to authenticated, service_role;

create trigger knowledge_base_documents_extract_legacy_images
before insert or update of data, status on public.knowledge_base_documents
for each row execute function kb_media_internal.persist_knowledge_base_images();

-- Touch only active documents that contain image fields. Keep versions,
-- actor, status and timestamps intact; this is a storage format change.
update public.knowledge_base_documents
   set data = data
 where document_type in ('service_catalog', 'media_assets')
   and status in ('published', 'draft')
   and data::text ~ '"(exampleImage|beforeImage|afterImage|image)Base64"[[:space:]]*:';
