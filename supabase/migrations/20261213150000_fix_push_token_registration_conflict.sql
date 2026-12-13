CREATE OR REPLACE FUNCTION public.register_push_token(
  p_token text,
  p_device_type text
)
RETURNS TABLE(success boolean, message text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN QUERY SELECT false, 'User is not authenticated';
    RETURN;
  END IF;

  IF p_token IS NULL OR TRIM(p_token) = '' THEN
    RETURN QUERY SELECT false, 'Token is required';
    RETURN;
  END IF;

  IF COALESCE(p_device_type, 'android') NOT IN ('android', 'ios', 'web') THEN
    RETURN QUERY SELECT false, 'Invalid device type';
    RETURN;
  END IF;

  INSERT INTO public.user_push_tokens (user_id, token, device_type)
  VALUES (auth.uid(), p_token, COALESCE(p_device_type, 'android'))
  ON CONFLICT (token)
  DO UPDATE SET
    user_id = EXCLUDED.user_id,
    device_type = EXCLUDED.device_type,
    updated_at = NOW();

  RETURN QUERY SELECT true, 'Token registered';
END;
$function$;
