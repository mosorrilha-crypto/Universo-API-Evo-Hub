-- Manual rollback for migration 0114. Run only after an authorized backup and
-- against the intended environment. Restore inline refs BEFORE rolling back
-- the application binary. Never drop the blob table in this rollback.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '5min';

drop trigger if exists knowledge_base_documents_extract_legacy_images on public.knowledge_base_documents;

create function kb_media_internal.restore_images_0114(value jsonb, owner_id uuid)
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
  reference text;
  image_base64 text;
begin
  case jsonb_typeof(value)
  when 'array' then
    select coalesce(jsonb_agg(kb_media_internal.restore_images_0114(item, owner_id) order by position), '[]'::jsonb)
      into result from jsonb_array_elements(value) with ordinality as items(item, position);
  when 'object' then
    result := '{}'::jsonb;
    for item_key, item_value in select key, val from jsonb_each(value) as fields(key, val) loop
      result := result || jsonb_build_object(item_key, kb_media_internal.restore_images_0114(item_value, owner_id));
    end loop;
    foreach prefix in array array['exampleImage', 'beforeImage', 'afterImage', 'image'] loop
      reference := result ->> (prefix || 'Id');
      if reference is null or reference !~ '^legacy-kb-[a-f0-9]{64}$' then continue; end if;
      select base64_data into image_base64 from public.knowledge_base_legacy_images
        where tenant_id = owner_id and image_id = reference;
      if not found then
        raise exception 'Cannot restore a missing legacy KB image (%). Rollback stopped.', reference;
      end if;
      result := (result - (prefix || 'Id')) || jsonb_build_object(prefix || 'Base64', image_base64);
    end loop;
  else
    return value;
  end case;
  return result;
end
$$;
revoke all on function kb_media_internal.restore_images_0114(jsonb, uuid) from public, anon, authenticated;

update public.knowledge_base_documents
   set data = kb_media_internal.restore_images_0114(data, tenant_id)
 where document_type in ('service_catalog', 'media_assets')
   and status in ('published', 'draft')
   and data::text ~ '"(exampleImage|beforeImage|afterImage|image)Id"[[:space:]]*:[[:space:]]*"legacy-kb-';

drop function kb_media_internal.restore_images_0114(jsonb, uuid);
commit;
