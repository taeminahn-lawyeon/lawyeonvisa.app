begin;
set local plpgsql.check_asserts=on;
do $tests$
begin
  assert not has_function_privilege('anon','lawyeon_messenger.search_attachment_text(text,bytea)','EXECUTE');
  set local role lawyeon_messenger_runtime;
  assert lawyeon_messenger.search_attachment_text('기록.TXT',convert_to(E'한국어\n검토\t2026','UTF8'))=E'한국어\n검토\t2026';
  assert lawyeon_messenger.search_attachment_text('notes.md',decode('fffe','hex')) is null;
  assert lawyeon_messenger.search_attachment_text('notes.md',decode('610062','hex')) is null;
  assert lawyeon_messenger.search_attachment_text('notes.yaml',decode('610362','hex')) is null;
  assert lawyeon_messenger.search_attachment_text('photo.png',convert_to('valid bytes but unsupported format','UTF8')) is null;
  assert lawyeon_messenger.search_attachment_text('large.json',convert_to(repeat('x',262145),'UTF8')) is null;
  assert length(lawyeon_messenger.search_attachment_text('limit.csv',convert_to(repeat('x',262144),'UTF8')))=262144;
end;
$tests$;
rollback;
