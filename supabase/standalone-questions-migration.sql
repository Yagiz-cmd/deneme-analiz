-- Bağımsız soru kayıtlarına izin ver.
ALTER TABLE public.da_questions
ALTER COLUMN exam_id DROP NOT NULL;