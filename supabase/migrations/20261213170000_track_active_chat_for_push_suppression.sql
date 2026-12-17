-- Track which conversation each authenticated user is actively viewing.
-- The push trigger checks updated_at within the last 60 seconds before sending FCM.
CREATE OR REPLACE FUNCTION public.set_active_conversation(p_conversation_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  INSERT INTO public.active_conversations (user_id, conversation_id, updated_at)
  VALUES (auth.uid(), p_conversation_id, now())
  ON CONFLICT (user_id)
  DO UPDATE SET
    conversation_id = EXCLUDED.conversation_id,
    updated_at = EXCLUDED.updated_at;
END;
$$;

CREATE OR REPLACE FUNCTION public.clear_active_conversation(p_conversation_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  DELETE FROM public.active_conversations
  WHERE user_id = auth.uid()
    AND conversation_id = p_conversation_id;
END;
$$;

REVOKE ALL ON FUNCTION public.set_active_conversation(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.clear_active_conversation(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_active_conversation(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.clear_active_conversation(uuid) TO authenticated;
