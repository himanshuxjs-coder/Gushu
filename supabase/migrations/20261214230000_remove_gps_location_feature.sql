-- Disable GPS/location collection and remove coordinates from session activity.
DROP FUNCTION IF EXISTS public.save_my_session_location(double precision, double precision, double precision);

DROP POLICY IF EXISTS "Users can insert their own session locations" ON public.account_session_locations;
DROP POLICY IF EXISTS "Users can update their own session locations" ON public.account_session_locations;
REVOKE ALL ON TABLE public.account_session_locations FROM anon, authenticated;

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
  device_key uuid
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  WITH current_sessions AS (
    SELECT s.id AS session_id, s.created_at AS login_at,
      coalesce(s.updated_at, s.created_at) AS last_seen_at,
      s.ip::text AS ip_address, s.user_agent, true AS is_active,
      s.id = nullif(auth.jwt()->>'session_id', '')::uuid AS is_current
    FROM auth.sessions s WHERE s.user_id = auth.uid()
  ),
  recent_ended_sessions AS (
    SELECT h.session_id, h.login_at, h.login_at AS last_seen_at,
      h.ip::text AS ip_address, h.user_agent, false AS is_active, false AS is_current
    FROM public.account_session_history h
    WHERE h.user_id = auth.uid()
      AND h.login_at >= now() - interval '7 days'
      AND NOT EXISTS (
        SELECT 1 FROM auth.sessions s
        WHERE s.id = h.session_id AND s.user_id = auth.uid()
      )
  ),
  all_sessions AS (
    SELECT * FROM current_sessions UNION ALL SELECT * FROM recent_ended_sessions
  )
  SELECT a.session_id, a.login_at, a.last_seen_at, a.ip_address, a.user_agent,
    a.is_active, a.is_current,
    coalesce(p.is_online AND p.last_seen_at > now() - interval '90 seconds', false) AS is_online,
    d.device_key
  FROM all_sessions a
  LEFT JOIN public.account_session_presence p
    ON p.user_id = auth.uid() AND p.session_id = a.session_id
  LEFT JOIN public.account_session_devices d
    ON d.user_id = auth.uid() AND d.session_id = a.session_id
  ORDER BY a.login_at DESC;
$function$;

REVOKE ALL ON FUNCTION public.get_my_session_activity() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_session_activity() TO authenticated;