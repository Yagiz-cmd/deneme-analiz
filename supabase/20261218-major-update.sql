-- Deneme Analiz · Büyük güncelleme
-- Yalnızca EKLEME / genişletme işlemleri içerir. Mevcut deneme, soru veya fotoğraf
-- kayıtlarını silmez. Canlı Supabase projesine uygulamadan önce yedek al.

begin;

create table if not exists public.da_topics (
  id uuid primary key default gen_random_uuid(),
  exam_type text not null check (exam_type in ('TYT', 'AYT')),
  branch text not null,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  normalized_name text not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint da_topics_exam_type_branch_name_key unique (exam_type, branch, normalized_name)
);

alter table public.da_topic_results
  add column if not exists branch text,
  add column if not exists topic_id uuid;

alter table public.da_questions
  add column if not exists exam_type text,
  add column if not exists branch text,
  add column if not exists topic_id uuid;

create table if not exists public.da_exam_branch_results (
  id uuid primary key default gen_random_uuid(),
  exam_id uuid not null references public.da_exams(id) on delete cascade,
  branch text not null,
  correct_count integer not null default 0 check (correct_count >= 0),
  wrong_count integer not null default 0 check (wrong_count >= 0),
  blank_count integer not null default 0 check (blank_count >= 0),
  net numeric(8,2) generated always as (correct_count - (wrong_count::numeric / 4)) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint da_exam_branch_results_exam_branch_key unique (exam_id, branch)
);

-- Eski branş bazlı deneme kayıtları için tür/branş bilgisini güvenli şekilde tamamla.
update public.da_questions q
set exam_type = case when e.subject like 'AYT%' then 'AYT' when e.subject like 'TYT%' then 'TYT' end,
    branch = case when e.subject in ('AYT Genel', 'TYT Genel') then q.branch else e.subject end
from public.da_exams e
where q.exam_id = e.id
  and (q.exam_type is null or (q.branch is null and e.subject not in ('AYT Genel', 'TYT Genel')));

update public.da_topic_results tr
set branch = e.subject
from public.da_exams e
where tr.exam_id = e.id
  and e.subject not in ('AYT Genel', 'TYT Genel')
  and tr.branch is null;

-- Geçmiş verilerden konu havuzu oluştur. Genel denemelerde branch bilinmiyorsa
-- yanlış bir branşa atamak yerine kaydı sınıflandırılmamış bırak.
insert into public.da_topics (exam_type, branch, name, normalized_name)
select distinct
  case when e.subject like 'AYT%' then 'AYT' else 'TYT' end,
  coalesce(tr.branch, case when e.subject not in ('AYT Genel', 'TYT Genel') then e.subject end),
  btrim(tr.topic_name),
  lower(btrim(tr.topic_name))
from public.da_topic_results tr
join public.da_exams e on e.id = tr.exam_id
where btrim(coalesce(tr.topic_name, '')) <> ''
  and coalesce(tr.branch, case when e.subject not in ('AYT Genel', 'TYT Genel') then e.subject end) is not null
on conflict (exam_type, branch, normalized_name) do nothing;

insert into public.da_topics (exam_type, branch, name, normalized_name)
select distinct
  q.exam_type,
  q.branch,
  btrim(q.topic_name),
  lower(btrim(q.topic_name))
from public.da_questions q
where q.exam_id is not null
  and q.exam_type in ('TYT', 'AYT')
  and q.branch is not null
  and btrim(coalesce(q.topic_name, '')) <> ''
on conflict (exam_type, branch, normalized_name) do nothing;

update public.da_topic_results tr
set topic_id = t.id
from public.da_exams e, public.da_topics t
where tr.exam_id = e.id
  and tr.topic_id is null
  and t.exam_type = case when e.subject like 'AYT%' then 'AYT' else 'TYT' end
  and t.branch = coalesce(tr.branch, case when e.subject not in ('AYT Genel', 'TYT Genel') then e.subject end)
  and t.normalized_name = lower(btrim(tr.topic_name));

update public.da_questions q
set topic_id = t.id
from public.da_topics t
where q.topic_id is null
  and q.exam_type = t.exam_type
  and q.branch = t.branch
  and lower(btrim(q.topic_name)) = t.normalized_name;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'da_topic_results_topic_id_fkey') then
    alter table public.da_topic_results
      add constraint da_topic_results_topic_id_fkey foreign key (topic_id)
      references public.da_topics(id) on delete set null;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'da_questions_topic_id_fkey') then
    alter table public.da_questions
      add constraint da_questions_topic_id_fkey foreign key (topic_id)
      references public.da_topics(id) on delete set null;
  end if;
end $$;

create index if not exists da_topics_branch_active_idx
  on public.da_topics (exam_type, branch, is_active, name);
create index if not exists da_topic_results_branch_idx
  on public.da_topic_results (branch, exam_id);
create index if not exists da_questions_classification_idx
  on public.da_questions (exam_type, branch, status, created_at desc);
create index if not exists da_questions_topic_id_idx
  on public.da_questions (topic_id);
create index if not exists da_topic_results_topic_id_idx
  on public.da_topic_results (topic_id);
create index if not exists da_exam_branch_results_exam_idx
  on public.da_exam_branch_results (exam_id, branch);

-- Düzenleme akışı: deneme ve konu toplamlarını tek transaction içinde yeniler.
-- Soru ve fotoğraf tablolarına dokunulmaz.
create or replace function public.da_update_exam_with_topics_v2(
  p_exam_id uuid,
  p_subject text,
  p_title text,
  p_exam_date date,
  p_correct_count integer,
  p_wrong_count integer,
  p_blank_count integer,
  p_notes text,
  p_topics jsonb,
  p_branch_results jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  topic_total integer := 0;
  branch_total integer := 0;
  expected_branches text[];
begin
  if p_subject not in ('AYT Genel', 'TYT Genel', 'AYT Matematik', 'AYT Fizik', 'AYT Kimya', 'AYT Biyoloji',
                       'TYT Matematik', 'TYT Türkçe', 'TYT Fen', 'TYT Sosyal') then
    raise exception 'Geçerli bir ders seçmelisin.';
  end if;
  if p_title is null or char_length(btrim(p_title)) not between 1 and 120 then
    raise exception 'Deneme adı 1-120 karakter arasında olmalı.';
  end if;
  if p_correct_count < 0 or p_wrong_count < 0 or p_blank_count < 0 then
    raise exception 'Doğru, yanlış ve boş sayıları negatif olamaz.';
  end if;

  update public.da_exams
    set subject = p_subject,
        title = btrim(p_title),
        exam_date = p_exam_date,
        correct_count = p_correct_count,
        wrong_count = p_wrong_count,
        blank_count = p_blank_count,
        notes = left(coalesce(p_notes, ''), 4000)
    where id = p_exam_id;
  if not found then raise exception 'Deneme kaydı bulunamadı.'; end if;

  delete from public.da_topic_results where exam_id = p_exam_id;

  insert into public.da_topic_results (exam_id, topic_name, wrong_count, blank_count, branch)
  select p_exam_id,
         btrim(item.topic_name),
         greatest(coalesce(item.wrong_count, 0), 0),
         greatest(coalesce(item.blank_count, 0), 0),
         item.branch
  from jsonb_to_recordset(coalesce(p_topics, '[]'::jsonb)) as item(
    topic_name text, wrong_count integer, blank_count integer, branch text
  )
  where btrim(coalesce(item.topic_name, '')) <> '';

  get diagnostics topic_total = row_count;

  delete from public.da_exam_branch_results where exam_id = p_exam_id;
  if p_subject = 'AYT Genel' then
    expected_branches := array['AYT Matematik', 'AYT Fizik', 'AYT Kimya', 'AYT Biyoloji'];
  elsif p_subject = 'TYT Genel' then
    expected_branches := array['TYT Matematik', 'TYT Türkçe', 'TYT Fen', 'TYT Sosyal'];
  else
    expected_branches := array[]::text[];
  end if;

  if cardinality(expected_branches) > 0 then
    if jsonb_array_length(coalesce(p_branch_results, '[]'::jsonb)) <> cardinality(expected_branches) then
      raise exception 'Genel denemede dört branşın sonucu bulunmalı.';
    end if;
    insert into public.da_exam_branch_results (exam_id, branch, correct_count, wrong_count, blank_count)
    select p_exam_id, item.branch, item.correct_count, item.wrong_count, item.blank_count
    from jsonb_to_recordset(coalesce(p_branch_results, '[]'::jsonb)) as item(
      branch text, correct_count integer, wrong_count integer, blank_count integer
    )
    where item.branch = any(expected_branches)
      and coalesce(item.correct_count, -1) >= 0
      and coalesce(item.wrong_count, -1) >= 0
      and coalesce(item.blank_count, -1) >= 0;
    get diagnostics branch_total = row_count;
    if branch_total <> cardinality(expected_branches) then
      raise exception 'Genel deneme branş sonuçları eksik veya geçersiz.';
    end if;
  end if;

  return jsonb_build_object('ok', true, 'exam_id', p_exam_id, 'topics_saved', topic_total, 'branch_results_saved', branch_total);
end;
$$;

revoke all on function public.da_update_exam_with_topics_v2(uuid, text, text, date, integer, integer, integer, text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.da_update_exam_with_topics_v2(uuid, text, text, date, integer, integer, integer, text, jsonb, jsonb) to service_role;

-- Konu yönetimi: yeniden adlandırma, arşivleme ve birleştirme.
create or replace function public.da_manage_topic(
  p_mode text,
  p_topic_id uuid,
  p_target_topic_id uuid default null,
  p_new_name text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  source_topic public.da_topics%rowtype;
  target_topic public.da_topics%rowtype;
  result_count integer := 0;
  source_result record;
  target_result_id uuid;
begin
  select * into source_topic from public.da_topics where id = p_topic_id for update;
  if not found then raise exception 'Konu kaydı bulunamadı.'; end if;

  if p_mode = 'rename' then
    if p_new_name is null or char_length(btrim(p_new_name)) not between 1 and 120 then
      raise exception 'Yeni konu adı 1-120 karakter arasında olmalı.';
    end if;
    if exists (
      select 1 from public.da_topics
      where id <> p_topic_id and exam_type = source_topic.exam_type
        and branch = source_topic.branch
        and normalized_name = lower(btrim(p_new_name))
    ) then raise exception 'Bu branşta aynı isimli aktif bir konu zaten var.'; end if;

    update public.da_topic_results
      set topic_name = btrim(p_new_name)
      where topic_id = p_topic_id;
    update public.da_questions
      set topic_name = btrim(p_new_name)
      where topic_id = p_topic_id;
    update public.da_topics
      set name = btrim(p_new_name), normalized_name = lower(btrim(p_new_name)), updated_at = now()
      where id = p_topic_id;
    return jsonb_build_object('ok', true, 'mode', p_mode, 'topic_id', p_topic_id);

  elsif p_mode = 'archive' then
    update public.da_topics set is_active = false, updated_at = now() where id = p_topic_id;
    return jsonb_build_object('ok', true, 'mode', p_mode, 'topic_id', p_topic_id);

  elsif p_mode = 'merge' then
    if p_target_topic_id is null or p_target_topic_id = p_topic_id then raise exception 'Birleştirme hedefi geçersiz.'; end if;
    select * into target_topic from public.da_topics where id = p_target_topic_id for update;
    if not found then raise exception 'Hedef konu bulunamadı.'; end if;
    if source_topic.exam_type <> target_topic.exam_type or source_topic.branch <> target_topic.branch then
      raise exception 'Yalnızca aynı sınav türü ve branştaki konular birleştirilebilir.';
    end if;

    for source_result in
      select * from public.da_topic_results where topic_id = p_topic_id
    loop
      select id into target_result_id
      from public.da_topic_results
      where exam_id = source_result.exam_id
        and coalesce(branch, source_topic.branch) = target_topic.branch
        and topic_id = p_target_topic_id
      limit 1;

      if target_result_id is not null then
        update public.da_topic_results
          set wrong_count = coalesce(wrong_count, 0) + coalesce(source_result.wrong_count, 0),
              blank_count = coalesce(blank_count, 0) + coalesce(source_result.blank_count, 0)
          where id = target_result_id;
        delete from public.da_topic_results where id = source_result.id;
      else
        update public.da_topic_results
          set topic_id = p_target_topic_id,
              topic_name = target_topic.name,
              branch = target_topic.branch
          where id = source_result.id;
      end if;
      target_result_id := null;
    end loop;

    update public.da_questions
      set topic_id = p_target_topic_id, topic_name = target_topic.name
      where topic_id = p_topic_id;
    update public.da_topics set is_active = false, updated_at = now() where id = p_topic_id;
    select count(*) into result_count from public.da_questions where topic_id = p_target_topic_id;
    return jsonb_build_object('ok', true, 'mode', p_mode, 'topic_id', p_topic_id,
      'target_topic_id', p_target_topic_id, 'target_question_count', result_count);
  else
    raise exception 'Desteklenmeyen konu işlemi.';
  end if;
end;
$$;

revoke all on function public.da_manage_topic(text, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.da_manage_topic(text, uuid, uuid, text) to service_role;

alter table public.da_topics enable row level security;
alter table public.da_exam_branch_results enable row level security;
drop policy if exists da_topics_public_read on public.da_topics;
create policy da_topics_public_read on public.da_topics for select to anon, authenticated using (true);
drop policy if exists da_exam_branch_results_public_read on public.da_exam_branch_results;
create policy da_exam_branch_results_public_read on public.da_exam_branch_results for select to anon, authenticated using (true);
grant select on public.da_topics, public.da_exam_branch_results to anon, authenticated;
grant all on public.da_topics, public.da_exam_branch_results to service_role;

commit;

-- Bilinçli olarak geriye dönük per-branch net tahmini yapılmadı. Eski genel denemelerde
-- branş bazlı doğru/yanlış/boş bilgisi kaynak veride bulunmadığından uydurulamaz.
