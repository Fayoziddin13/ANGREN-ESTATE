-- Rollback of 20261207120000_monetization_promo_referrals (run ONLY after checking the data).
--
-- Safe order: first deploy application code that does not call the v2 functions (the app
-- falls back automatically when referral_codes is missing), then run this file.
-- It refuses to run while promo or referral data created by the migration exists, so no
-- business record is ever deleted by a rollback.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.promo_redemptions WHERE submission_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM public.referral_codes)
     OR EXISTS (SELECT 1 FROM public.referrals)
     OR EXISTS (SELECT 1 FROM public.listing_submissions WHERE free_reason = 'promo_code')
     OR EXISTS (SELECT 1 FROM public.promo_codes WHERE discount_type = 'free') THEN
    RAISE EXCEPTION 'rollback refused: promo / referral data from 20261207120000 exists';
  END IF;
END $$;

DROP TRIGGER IF EXISTS trg_listing_submission_promo_referral ON public.listing_submissions;
DROP TRIGGER IF EXISTS trg_payment_orders_promo_paid ON public.payment_orders;
DROP FUNCTION IF EXISTS public.trg_listing_submission_promo_referral();
DROP FUNCTION IF EXISTS public.trg_payment_orders_promo_paid();
DROP FUNCTION IF EXISTS public.mon_referral_decide_reward(uuid, text, text, text, text);
DROP FUNCTION IF EXISTS public.mon_referral_on_listing_approved(uuid);
DROP FUNCTION IF EXISTS public.mon_referral_attach_pending_telegram(bigint, uuid);
DROP FUNCTION IF EXISTS public.mon_referral_capture_telegram(bigint, text);
DROP FUNCTION IF EXISTS public.mon_referral_attach(uuid, text, text, text);
DROP FUNCTION IF EXISTS public.mon_referral_code(uuid);
DROP FUNCTION IF EXISTS public.mon_submit_listing_v2(uuid, uuid, text, text, text, boolean, text, jsonb, text[], text[], text, text, text);
DROP FUNCTION IF EXISTS public.mon_price_listing_v2(uuid, text, text[], boolean, text);

DROP TABLE IF EXISTS public.referral_pending_telegram;
DROP TABLE IF EXISTS public.referral_ledger;
DROP TABLE IF EXISTS public.referral_rewards;
DROP TABLE IF EXISTS public.referrals;
DROP TABLE IF EXISTS public.referral_codes;

DROP INDEX IF EXISTS public.uq_promo_redemptions_submission;
DROP INDEX IF EXISTS public.idx_promo_redemptions_account_state;
ALTER TABLE public.promo_redemptions DROP CONSTRAINT IF EXISTS chk_promo_redemption_target;
ALTER TABLE public.promo_redemptions DROP COLUMN IF EXISTS submission_id;
ALTER TABLE public.promo_redemptions ALTER COLUMN order_id SET NOT NULL;

ALTER TABLE public.listing_submissions DROP CONSTRAINT IF EXISTS listing_submissions_free_reason_check;
ALTER TABLE public.listing_submissions ADD CONSTRAINT listing_submissions_free_reason_check
  CHECK (free_reason IN ('first_listing', 'payments_disabled'));
ALTER TABLE public.promo_codes DROP CONSTRAINT IF EXISTS promo_codes_discount_type_check;
ALTER TABLE public.promo_codes ADD CONSTRAINT promo_codes_discount_type_check
  CHECK (discount_type IN ('percent', 'fixed', 'fixed_amount'));

-- mon_create_listing_order: re-run section 6 of 20261205120000_simple_listing_pricing.sql.
-- mon_settings: re-run its definition from 20261129121000 (only the default keys differ).
