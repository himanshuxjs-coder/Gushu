-- Keep exactly one location per account: the most recently captured position.
-- Older location rows are intentionally discarded.
WITH ranked_locations AS (
  SELECT user_id, session_id,
         row_number() OVER (PARTITION BY user_id ORDER BY captured_at DESC, session_id) AS row_num
  FROM public.account_session_locations
)
DELETE FROM public.account_session_locations l
USING ranked_locations r
WHERE l.user_id = r.user_id
  AND l.session_id = r.session_id
  AND r.row_num > 1;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.account_session_locations'::regclass
      AND conname = 'account_session_locations_one_row_per_user'
  ) THEN
    ALTER TABLE public.account_session_locations
      ADD CONSTRAINT account_session_locations_one_row_per_user UNIQUE (user_id);
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.save_my_session_location(
  p_latitude double precision,
  p_longitude double precision,
  p_accuracy_m double precision DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO ''
AS $function$
DECLARE
  v_user_id uuid := auth.uid();
  v_session_id uuid := nullif(auth.jwt()->>'session_id', '')::uuid;
BEGIN
  IF v_user_id IS NULL OR v_session_id IS NULL
     OR p_latitude IS NULL OR p_longitude IS NULL
     OR p_latitude NOT BETWEEN -90 AND 90
     OR p_longitude NOT BETWEEN -180 AND 180
     OR (p_accuracy_m IS NOT NULL AND p_accuracy_m < 0) THEN
    RETURN false;
  END IF;

  INSERT INTO public.account_session_locations
    (user_id, session_id, latitude, longitude, accuracy_m, captured_at)
  VALUES
    (v_user_id, v_session_id, p_latitude, p_longitude, p_accuracy_m, now())
  ON CONFLICT (user_id) DO UPDATE
    SET session_id = EXCLUDED.session_id,
        latitude = EXCLUDED.latitude,
        longitude = EXCLUDED.longitude,
        accuracy_m = EXCLUDED.accuracy_m,
        captured_at = EXCLUDED.captured_at
    WHERE public.account_session_locations.user_id = v_user_id;

  RETURN FOUND;
END;
$function$;

REVOKE ALL ON FUNCTION public.save_my_session_location(double precision, double precision, double precision) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_my_session_location(double precision, double precision, double precision) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_my_session_activity()
RETURNS TABLE(
  session_id uuid,
  login_at timestamptz,
  last_seen_at timestamptz,
  ip_address text,
  user_agent text,
  is_active boolean,
  is_current boolean,
  is_online boolean,
  latitude double precision,
  longitude double precision,
  accuracy_m double precision,
  location_captured_at timestamptz,
  device_key uuid
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  WITH current_sessions AS (
    SELECT
      s.id AS session_id,
      s.created_at AS login_at,
      coalesce(s.updated_at, s.created_at) AS last_seen_at,
      s.ip::text AS ip_address,
      s.user_agent,
      true AS is_active,
      s.id = nullif(auth.jwt()->>'session_id', '')::uuid AS is_current
    FROM auth.sessions s
    WHERE s.user_id = auth.uid()
  ),
  recent_ended_sessions AS (
    SELECT
      h.session_id,
      h.login_at,
      h.login_at AS last_seen_at,
      h.ip::text AS ip_address,
      h.user_agent,
      false AS is_active,
      false AS is_current
    FROM public.account_session_history h
    WHERE h.user_id = auth.uid()
      AND h.login_at >= now() - interval '7 days'
      AND NOT EXISTS (
        SELECT 1 FROM auth.sessions s
        WHERE s.id = h.session_id AND s.user_id = auth.uid()
      )
  ),
  all_sessions AS (
    SELECT * FROM current_sessions
    UNION ALL
    SELECT * FROM recent_ended_sessions
  )
  SELECT
    a.session_id,
    a.login_at,
    a.last_seen_at,
    a.ip_address,
    a.user_agent,
    a.is_active,
    a.is_current,
    coalesce(p.is_online AND p.last_seen_at > now() - interval '90 seconds', false) AS is_online,
    l.latitude,
    l.longitude,
    l.accuracy_m,
    l.captured_at,
    d.device_key
  FROM all_sessions a
  LEFT JOIN public.account_session_presence p
    ON p.user_id = auth.uid() AND p.session_id = a.session_id
  LEFT JOIN public.account_session_locations l
    ON l.user_id = auth.uid() AND a.is_current
  LEFT JOIN public.account_session_devices d
    ON d.user_id = auth.uid() AND d.session_id = a.session_id
  ORDER BY a.login_at DESC;
$function$;

REVOKE ALL ON FUNCTION public.get_my_session_activity() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_session_activity() TO authenticated;