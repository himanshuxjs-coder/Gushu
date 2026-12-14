-- Accurate per-session online state for the device/session manager.
-- Reuses the existing authenticated presence heartbeat instead of adding another timer.
CREATE TABLE IF NOT EXISTS public.account_session_presence (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  session_id uuid PRIMARY KEY,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  is_online boolean NOT NULL DEFAULT false
);

CREATE INDEX IF NOT EXISTS account_session_presence_user_id_idx
  ON public.account_session_presence(user_id);

ALTER TABLE public.account_session_presence ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.account_session_presence FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.heartbeat_my_session()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_session_id uuid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
BEGIN
  IF v_user_id IS NULL OR v_session_id IS NULL THEN
    RAISE EXCEPTION 'Authenticated session required';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM auth.sessions s
    WHERE s.id = v_session_id AND s.user_id = v_user_id
  ) THEN
    RAISE EXCEPTION 'Session is no longer active';
  END IF;

  INSERT INTO public.account_session_presence(user_id, session_id, last_seen_at, is_online)
  VALUES (v_user_id, v_session_id, now(), true)
  ON CONFLICT (session_id) DO UPDATE
    SET user_id = EXCLUDED.user_id,
        last_seen_at = EXCLUDED.last_seen_at,
        is_online = true;

  UPDATE public.profiles
  SET last_seen_at = now()
  WHERE id = v_user_id
    AND incognito_mode IS NOT TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.mark_my_session_offline()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_session_id uuid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
BEGIN
  IF v_user_id IS NULL OR v_session_id IS NULL THEN
    RETURN;
  END IF;

  UPDATE public.account_session_presence
  SET is_online = false, last_seen_at = now()
  WHERE user_id = v_user_id AND session_id = v_session_id;

  UPDATE public.profiles
  SET last_seen_at = now()
  WHERE id = v_user_id;
END;
$$;

REVOKE ALL ON FUNCTION public.heartbeat_my_session() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.mark_my_session_offline() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.heartbeat_my_session() TO authenticated;
GRANT EXECUTE ON FUNCTION public.mark_my_session_offline() TO authenticated;

DROP FUNCTION IF EXISTS public.get_my_session_activity();

CREATE FUNCTION public.get_my_session_activity()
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
SET search_path = ''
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
    ON l.user_id = auth.uid() AND l.session_id = a.session_id
  LEFT JOIN public.account_session_devices d
    ON d.user_id = auth.uid() AND d.session_id = a.session_id
  ORDER BY a.login_at DESC;
$function$;

REVOKE ALL ON FUNCTION public.get_my_session_activity() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_my_session_activity() TO authenticated;
