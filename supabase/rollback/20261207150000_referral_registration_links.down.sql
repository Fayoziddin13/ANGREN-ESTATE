-- Rollback of 20261207150000_referral_registration_links (run ONLY after checking the data).
--
-- Safe order: first deploy application code that does not call the new functions (the app
-- shows «migration not applied» while referral_codes.is_active is missing), then run this
-- file, then re-run the CREATE OR REPLACE FUNCTION blocks of 20261207120000 for
-- mon_settings, mon_referral_attach, mon_referral_capture_telegram,
-- mon_referral_on_listing_approved and mon_referral_decide_reward (their signatures did
-- not change, so they simply replace the newer bodies).
-- It refuses to run while links issued by the admin or money counted for them exist, so
-- no business record or payment history is ever deleted by a rollback. The added columns
-- (is_active, issued_by, note, updated_at) are left in place: they are harmless.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.referral_codes WHERE issued_by IS NOT NULL)
     OR EXISTS (SELECT 1 FROM public.referral_rewards)
     OR EXISTS (SELECT 1 FROM public.referral_ledger WHERE entry_type = 'reversal') THEN
    RAISE EXCEPTION 'rollback refused: referral links / rewards from 20261207150000 exist';
  END IF;
END $$;

DROP FUNCTION IF EXISTS public.mon_referral_pay_account(uuid, text, text);
DROP FUNCTION IF EXISTS public.mon_referral_qualify_registration(uuid);
DROP FUNCTION IF EXISTS public.mon_referral_set_code_active(uuid, boolean, text);
DROP FUNCTION IF EXISTS public.mon_referral_issue_code(uuid, text, text);
DROP TRIGGER IF EXISTS trg_referral_codes_updated_at ON public.referral_codes;

ALTER TABLE public.referral_ledger DROP CONSTRAINT IF EXISTS referral_ledger_entry_type_check;
ALTER TABLE public.referral_ledger ADD CONSTRAINT referral_ledger_entry_type_check
  CHECK (entry_type IN ('reward_approved', 'payout'));
