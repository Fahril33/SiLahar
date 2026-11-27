-- Migration 029: Reporter Team Registration (unit_name) RPC support
-- Allows registered reporters to explicitly save their assigned team in reporter_directory.

CREATE OR REPLACE FUNCTION public.update_reporter_team(
  reporter_id uuid,
  next_team text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  cleaned_team text := upper(trim(coalesce(next_team, '')));
BEGIN
  IF reporter_id IS NULL THEN
    RAISE EXCEPTION 'ID pelapor tidak valid.';
  END IF;

  UPDATE public.reporter_directory
  SET
    unit_name = NULLIF(cleaned_team, ''),
    updated_at = now()
  WHERE id = reporter_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.update_reporter_team(uuid, text) TO anon, authenticated;
