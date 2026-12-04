-- ==============================================================================
-- ANGREN ESTATE — PHASE 2 (Migration A): P0 Security, Auth Linking & Server Favorites
-- Additive & backward-compatible. Do NOT drop existing tables or data.
-- ==============================================================================

-- 1. P0 SEC-06 Extension: Hide contact_phone, contact_telegram, telegram & amenities from direct anon/authenticated REST
REVOKE SELECT ON public.properties FROM anon, authenticated;

GRANT SELECT (
  id, slug, status, deal_type, transaction_type, property_type,
  title_uz, title_ru, description_uz, description_ru,
  price, price_uzs, price_usd, currency, price_negotiable,
  area, area_sqm, living_area, living_area_sqm, area_sotikh,
  rooms, bathrooms, floors, floor, floor_number, total_floors,
  renovation, furniture, parking,
  gas, water, electricity, sewerage, heating, utilities,
  air_conditioning, elevator, internet, balcony,
  city, district, district_name_uz, district_name_ru, neighborhood,
  address, address_uz, address_ru,
  latitude, longitude, geom, polygon_geom, polygon_coordinates,
  photos, images, main_image, video_url, realtor_id,
  views_count, favorites_count, contacts_count,
  created_at, updated_at, published_at
) ON public.properties TO anon, authenticated;

-- 2. P0: Revoke EXECUTE on rls_auto_enable() if present
DO $$
BEGIN
  IF to_regprocedure('public.rls_auto_enable()') IS NOT NULL THEN
    REVOKE EXECUTE ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated;
  END IF;
END $$;

-- 3. P0: Tighten excessive SQL table grants on legacy tables
REVOKE ALL ON public.app_settings, public.cities, public.districts, public.regions,
  public.leads, public.profiles, public.realtors, public.favorites, public.analytics_events, public.rate_limits
  FROM PUBLIC, anon, authenticated;

GRANT SELECT ON public.app_settings, public.cities, public.districts, public.regions, public.realtors
  TO anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.favorites TO authenticated;
-- Users may edit only their display fields; role, status, phone and id stay server-managed
-- (column privilege + trg_protect_profile_fields below: two independent guards).
GRANT SELECT ON public.profiles TO authenticated;
GRANT UPDATE (full_name, avatar_url) ON public.profiles TO authenticated;
GRANT INSERT ON public.analytics_events TO anon, authenticated;

-- 4. P0: Eliminate multiple_permissive_policies & auth_rls_initplan warnings cleanly (idempotent)
DROP POLICY IF EXISTS "Admin full app_settings access" ON public.app_settings;
DROP POLICY IF EXISTS "Admin insert app_settings" ON public.app_settings;
DROP POLICY IF EXISTS "Admin update app_settings" ON public.app_settings;
DROP POLICY IF EXISTS "Admin delete app_settings" ON public.app_settings;
CREATE POLICY "Admin insert app_settings" ON public.app_settings FOR INSERT TO authenticated WITH CHECK (public.is_admin());
CREATE POLICY "Admin update app_settings" ON public.app_settings FOR UPDATE TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());
CREATE POLICY "Admin delete app_settings" ON public.app_settings FOR DELETE TO authenticated USING (public.is_admin());

DROP POLICY IF EXISTS "Admin full properties access" ON public.properties;
DROP POLICY IF EXISTS "Admin insert properties" ON public.properties;
DROP POLICY IF EXISTS "Admin update properties" ON public.properties;
DROP POLICY IF EXISTS "Admin delete properties" ON public.properties;
CREATE POLICY "Admin insert properties" ON public.properties FOR INSERT TO authenticated WITH CHECK (public.is_admin());
CREATE POLICY "Admin update properties" ON public.properties FOR UPDATE TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());
CREATE POLICY "Admin delete properties" ON public.properties FOR DELETE TO authenticated USING (public.is_admin());

DROP POLICY IF EXISTS "Admin full realtors access" ON public.realtors;
DROP POLICY IF EXISTS "Admin insert realtors" ON public.realtors;
DROP POLICY IF EXISTS "Admin update realtors" ON public.realtors;
DROP POLICY IF EXISTS "Admin delete realtors" ON public.realtors;
CREATE POLICY "Admin insert realtors" ON public.realtors FOR INSERT TO authenticated WITH CHECK (public.is_admin());
CREATE POLICY "Admin update realtors" ON public.realtors FOR UPDATE TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());
CREATE POLICY "Admin delete realtors" ON public.realtors FOR DELETE TO authenticated USING (public.is_admin());

DROP POLICY IF EXISTS "Public read regions" ON public.regions;
CREATE POLICY "Public read regions" ON public.regions FOR SELECT TO anon, authenticated USING (true);
DROP POLICY IF EXISTS "Public read cities" ON public.cities;
CREATE POLICY "Public read cities" ON public.cities FOR SELECT TO anon, authenticated USING (true);
DROP POLICY IF EXISTS "Public read districts" ON public.districts;
CREATE POLICY "Public read districts" ON public.districts FOR SELECT TO anon, authenticated USING (true);

-- Optimize favorites policies with (select auth.uid())
DROP POLICY IF EXISTS "Users manage own favorites" ON public.favorites;
DROP POLICY IF EXISTS "Users read own favorites" ON public.favorites;
DROP POLICY IF EXISTS "Users insert own favorites" ON public.favorites;
DROP POLICY IF EXISTS "Users delete own favorites" ON public.favorites;

CREATE POLICY "Users read own favorites"
  ON public.favorites FOR SELECT TO authenticated
  USING ((select auth.uid()) = user_id);
CREATE POLICY "Users insert own favorites"
  ON public.favorites FOR INSERT TO authenticated
  WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "Users delete own favorites"
  ON public.favorites FOR DELETE TO authenticated
  USING ((select auth.uid()) = user_id);

-- 5. Align public.profiles safely with Google/Telegram auth expectations
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS phone VARCHAR(50),
  ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS auth_provider VARCHAR(30) DEFAULT 'google',
  ADD COLUMN IF NOT EXISTS telegram_user_id BIGINT,
  ADD COLUMN IF NOT EXISTS telegram_username TEXT,
  ADD COLUMN IF NOT EXISTS google_id TEXT,
  ADD COLUMN IF NOT EXISTS last_activity TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'check_profiles_status') THEN
    ALTER TABLE public.profiles ADD CONSTRAINT check_profiles_status
      CHECK (status IN ('active', 'disabled', 'blocked'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_profiles_status ON public.profiles(status);
CREATE INDEX IF NOT EXISTS idx_profiles_telegram_user_id ON public.profiles(telegram_user_id) WHERE telegram_user_id IS NOT NULL;

DROP POLICY IF EXISTS "Users read own profile" ON public.profiles;
CREATE POLICY "Users read own profile"
  ON public.profiles FOR SELECT TO authenticated
  USING ((select auth.uid()) = id);

DROP POLICY IF EXISTS "Users update own profile" ON public.profiles;
CREATE POLICY "Users update own profile"
  ON public.profiles FOR UPDATE TO authenticated
  USING ((select auth.uid()) = id)
  WITH CHECK ((select auth.uid()) = id);

-- SECURITY INVOKER on purpose: inside a SECURITY DEFINER function current_user is the
-- owner (postgres), so the role check below would never fire and any signed-in user
-- could rewrite their own role/status through the REST API.
CREATE OR REPLACE FUNCTION public.protect_profile_fields_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF current_user NOT IN ('postgres', 'service_role', 'supabase_admin')
     AND COALESCE(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' THEN
    IF NEW.role IS DISTINCT FROM OLD.role THEN
      RAISE EXCEPTION 'Unauthorized: Users cannot modify their own role.';
    END IF;
    IF NEW.status IS DISTINCT FROM OLD.status THEN
      RAISE EXCEPTION 'Unauthorized: Users cannot modify their own status.';
    END IF;
    IF NEW.id IS DISTINCT FROM OLD.id THEN
      RAISE EXCEPTION 'Unauthorized: Users cannot change profile ID.';
    END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.protect_profile_fields_update() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_protect_profile_fields ON public.profiles;
CREATE TRIGGER trg_protect_profile_fields
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_profile_fields_update();

-- 6. Secure One-Time Auth Challenges for Telegram Web Registration & Explicit Google<->Telegram Linking
CREATE TABLE IF NOT EXISTS public.customer_auth_challenges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  purpose TEXT NOT NULL CHECK (purpose IN ('telegram_login', 'link_telegram_to_google', 'link_google_to_telegram')),
  nonce TEXT NOT NULL UNIQUE CHECK (nonce ~ '^[A-Za-z0-9_-]{16,64}$'),
  poll_secret_hash TEXT NOT NULL,
  initiator_account_id UUID REFERENCES public.customer_accounts(id) ON DELETE CASCADE,
  initiator_google_uid UUID,
  verified_account_id UUID REFERENCES public.customer_accounts(id) ON DELETE CASCADE,
  verified_tg_user_id BIGINT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'consumed', 'expired')),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_customer_auth_challenges_expires ON public.customer_auth_challenges (expires_at);

ALTER TABLE public.customer_auth_challenges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.customer_auth_challenges FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.customer_auth_challenges TO service_role;

-- 7. Safe Explicit Identity Linking RPC (NEVER auto-merges accounts by phone number alone!)
CREATE OR REPLACE FUNCTION public.mon_link_customer_identity(
  p_account_id UUID,
  p_provider TEXT,
  p_subject TEXT,
  p_email TEXT DEFAULT NULL,
  p_phone_e164 TEXT DEFAULT NULL,
  p_phone_verified BOOLEAN DEFAULT false,
  p_telegram_username TEXT DEFAULT NULL,
  p_actor_id TEXT DEFAULT 'system'
)
RETURNS TABLE(account_id UUID, identity_id UUID, account_status TEXT, linked_new BOOLEAN)
LANGUAGE plpgsql
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_account public.customer_accounts%ROWTYPE;
  v_existing public.customer_identities%ROWTYPE;
  v_linked_new BOOLEAN := false;
  v_verified BOOLEAN := coalesce(p_phone_verified, false) AND p_phone_e164 IS NOT NULL;
BEGIN
  IF p_provider IS NULL OR p_provider NOT IN ('google', 'telegram') OR coalesce(p_subject, '') = '' THEN
    RAISE EXCEPTION 'MON:invalid_identity';
  END IF;

  SELECT * INTO v_account FROM public.customer_accounts WHERE id = p_account_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MON:account_not_found';
  END IF;
  IF v_account.status <> 'active' THEN
    RAISE EXCEPTION 'MON:account_blocked';
  END IF;

  SELECT * INTO v_existing
  FROM public.customer_identities
  WHERE provider = p_provider AND provider_subject = p_subject
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing.account_id <> p_account_id THEN
      RAISE EXCEPTION 'MON:identity_already_linked_other_account';
    END IF;
    UPDATE public.customer_identities
    SET email = coalesce(p_email, email),
        phone_e164 = CASE
          WHEN v_verified THEN p_phone_e164
          WHEN phone_verified THEN phone_e164
          ELSE coalesce(p_phone_e164, phone_e164)
        END,
        phone_verified = phone_verified OR v_verified,
        telegram_username = coalesce(p_telegram_username, telegram_username),
        last_seen_at = now()
    WHERE id = v_existing.id
    RETURNING * INTO v_existing;
  ELSE
    INSERT INTO public.customer_identities
      (account_id, provider, provider_subject, email, phone_e164, phone_verified, telegram_username, last_seen_at)
    VALUES
      (p_account_id, p_provider, p_subject, p_email, p_phone_e164, v_verified, p_telegram_username, now())
    RETURNING * INTO v_existing;
    v_linked_new := true;
  END IF;

  PERFORM public.mon_audit(
    'customer', p_actor_id, 'account.identity_linked', 'customer_account', p_account_id::text,
    NULL, jsonb_build_object('provider', p_provider, 'identity_id', v_existing.id, 'linked_new', v_linked_new)
  );

  RETURN QUERY SELECT v_account.id, v_existing.id, v_account.status, v_linked_new;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_link_customer_identity(UUID, TEXT, TEXT, TEXT, TEXT, BOOLEAN, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_link_customer_identity(UUID, TEXT, TEXT, TEXT, TEXT, BOOLEAN, TEXT, TEXT)
  TO service_role;

-- 8. Server-Side Favorites anchored to canonical customer_account_id (existing table, no duplicate table!)
ALTER TABLE public.favorites ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE public.favorites ADD COLUMN IF NOT EXISTS account_id UUID REFERENCES public.customer_accounts(id) ON DELETE CASCADE;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_favorites_owner') THEN
    ALTER TABLE public.favorites ADD CONSTRAINT chk_favorites_owner
      CHECK (user_id IS NOT NULL OR account_id IS NOT NULL);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_favorites_account_property
  ON public.favorites (account_id, property_id)
  WHERE account_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_favorites_account_id
  ON public.favorites (account_id)
  WHERE account_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.mon_sync_favorites(
  p_account_id UUID,
  p_action TEXT DEFAULT 'list',
  p_property_id TEXT DEFAULT NULL,
  p_merge_property_ids TEXT[] DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_account public.customer_accounts%ROWTYPE;
  v_pid TEXT;
  v_ids TEXT[];
BEGIN
  SELECT * INTO v_account FROM public.customer_accounts WHERE id = p_account_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MON:account_not_found';
  END IF;
  IF v_account.status <> 'active' THEN
    RAISE EXCEPTION 'MON:account_blocked';
  END IF;

  IF p_action NOT IN ('list', 'add', 'remove', 'merge') THEN
    RAISE EXCEPTION 'MON:invalid_action';
  END IF;

  -- Backfill legacy Google user_id favorites belonging to linked Google identities on this account,
  -- then remove those migrated unlinked duplicates so deleting a favorite does not resurrect it.
  INSERT INTO public.favorites (account_id, property_id)
  SELECT p_account_id, f.property_id
  FROM public.favorites f
  JOIN public.customer_identities ci
    ON ci.account_id = p_account_id
   AND ci.provider = 'google'
   AND f.user_id::text = ci.provider_subject
  WHERE f.account_id IS NULL
  ON CONFLICT (account_id, property_id) WHERE account_id IS NOT NULL DO NOTHING;

  DELETE FROM public.favorites f
  USING public.customer_identities ci
  WHERE f.account_id IS NULL
    AND ci.account_id = p_account_id
    AND ci.provider = 'google'
    AND f.user_id::text = ci.provider_subject;

  IF p_action IN ('add', 'merge') AND p_merge_property_ids IS NOT NULL THEN
    FOREACH v_pid IN ARRAY p_merge_property_ids LOOP
      IF EXISTS (SELECT 1 FROM public.properties p WHERE p.id = v_pid AND p.status = 'published') THEN
        INSERT INTO public.favorites (account_id, property_id)
        VALUES (p_account_id, v_pid)
        ON CONFLICT (account_id, property_id) WHERE account_id IS NOT NULL DO NOTHING;
      END IF;
    END LOOP;
  END IF;

  IF p_action = 'add' AND p_property_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.properties p WHERE p.id = p_property_id AND p.status = 'published') THEN
      RAISE EXCEPTION 'MON:property_not_found';
    END IF;
    INSERT INTO public.favorites (account_id, property_id)
    VALUES (p_account_id, p_property_id)
    ON CONFLICT (account_id, property_id) WHERE account_id IS NOT NULL DO NOTHING;
  ELSIF p_action = 'remove' AND p_property_id IS NOT NULL THEN
    DELETE FROM public.favorites
    WHERE account_id = p_account_id AND property_id = p_property_id;
  END IF;

  SELECT coalesce(array_agg(f.property_id ORDER BY f.created_at DESC), '{}'::text[])
  INTO v_ids
  FROM public.favorites f
  JOIN public.properties p ON p.id = f.property_id
  WHERE f.account_id = p_account_id AND p.status = 'published';

  RETURN jsonb_build_object('ok', true, 'account_id', p_account_id, 'favorites', to_jsonb(v_ids));
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_sync_favorites(UUID, TEXT, TEXT, TEXT[])
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_sync_favorites(UUID, TEXT, TEXT, TEXT[])
  TO service_role;
