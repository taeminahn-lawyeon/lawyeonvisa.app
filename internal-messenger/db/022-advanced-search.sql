-- No copied document index. The caller reads a file under the same room and message policies as downloads.
create function lawyeon_messenger.search_attachment_text(p_name text,p_bytes bytea)
returns text language plpgsql immutable strict security invoker set search_path='' as $$
declare decoded text;
begin
  if p_name !~* '\.(txt|md|csv|tsv|log|json|ya?ml)$' or octet_length(p_bytes)>262144 then return null; end if;
  begin
    decoded:=convert_from(p_bytes,'UTF8');
  exception when character_not_in_repertoire or untranslatable_character then return null;
  end;
  -- NUL is rejected by convert_from. Permit tabs and ordinary line breaks and reject other C0/C1 controls.
  if decoded ~ U&'[\0001-\0008\000B-\000C\000E-\001F\007F-\009F]' then return null; end if;
  return decoded;
end;
$$;
revoke all on function lawyeon_messenger.search_attachment_text(text,bytea)
  from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;
grant execute on function lawyeon_messenger.search_attachment_text(text,bytea) to lawyeon_messenger_runtime;
create index if not exists messages_workspace_search_time_idx on lawyeon_messenger.messages(created_at desc,id desc)
  where deleted_at is null;
