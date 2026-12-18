-- Add an admin-managed completion marker for exam-bound questions.
-- Existing question records remain unchanged; NULL means not marked as solved.

alter table public.da_questions
  add column if not exists solved_at timestamptz;

create index if not exists da_questions_solved_scope_idx
  on public.da_questions (exam_type, branch, solved_at)
  where exam_id is not null;

comment on column public.da_questions.solved_at is
  'Timestamp when an administrator marked this exam-bound question as solved; NULL means not solved.';
