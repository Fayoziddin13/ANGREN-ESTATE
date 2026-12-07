-- Rollback of 20261207180000: only removes the two delete functions (no data was changed by
-- the migration itself; rows already deleted through them stay deleted — their copy is in
-- monetization_audit_logs, actions 'sticker.deleted' / 'submission.deleted').
DROP FUNCTION IF EXISTS public.mon_admin_delete_submission(uuid, text, text);
DROP FUNCTION IF EXISTS public.mon_admin_delete_sticker(text, text);
