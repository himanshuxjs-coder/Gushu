-- Keep push notifications content-free: no sender, message, or chat identifiers.
CREATE OR REPLACE FUNCTION public.handle_new_message_push_notification()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, net, extensions
AS $$
DECLARE
  token_record RECORD;
  supabase_url TEXT;
BEGIN
  supabase_url := COALESCE(
    NULLIF(current_setting('SUPABASE_URL', true), ''),
    'https://sixmxaxsvtafvrjewitd.supabase.co'
  );

  FOR token_record IN
    SELECT DISTINCT upt.token, upt.user_id
    FROM public.user_push_tokens AS upt
    JOIN public.conversation_status AS membership
      ON membership.user_id = upt.user_id
    WHERE membership.conversation_id = NEW.conversation_id
      AND membership.user_id <> NEW.sender_id
      AND membership.has_left = false
      AND COALESCE(
        (
          SELECT settings.notification_enabled
          FROM public.conversation_settings AS settings
          WHERE settings.conversation_id = NEW.conversation_id
            AND settings.user_id = upt.user_id
        ),
        true
      )
  LOOP
    PERFORM net.http_post(
      url := supabase_url || '/functions/v1/send-push',
      headers := '{"Content-Type":"application/json"}'::jsonb,
      body := jsonb_build_object('token', token_record.token)
    );
  END LOOP;

  RETURN NEW;
END;
$$;
