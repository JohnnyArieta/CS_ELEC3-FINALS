-- ============================================================
-- PostGIS — proximity, geofencing, buffer (paste all in SQL Editor)
-- ============================================================

DO $$
DECLARE
  s text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'postgis') THEN
    BEGIN
      EXECUTE 'CREATE EXTENSION IF NOT EXISTS postgis WITH SCHEMA extensions';
    EXCEPTION
      WHEN OTHERS THEN
        EXECUTE 'CREATE EXTENSION IF NOT EXISTS postgis WITH SCHEMA public';
    END;
  END IF;

  SELECT n.nspname INTO s
  FROM pg_extension e
  JOIN pg_namespace n ON n.oid = e.extnamespace
  WHERE e.extname = 'postgis';

  IF s IS NULL THEN
    RAISE EXCEPTION 'PostGIS not installed. Enable it in Database → Extensions then re-run.';
  END IF;

  EXECUTE format('ALTER TABLE public.locations ADD COLUMN IF NOT EXISTS geom %I.geometry(Point, 4326)', s);
  EXECUTE format(
    'UPDATE public.locations SET geom = %I.ST_SetSRID(%I.ST_MakePoint(lng, lat), 4326)
     WHERE geom IS NULL AND lat IS NOT NULL AND lng IS NOT NULL',
    s, s
  );
END;
$$;

SET search_path = public, extensions, pg_temp;

-- Drop old versions first (return type / signature may have changed)
DROP FUNCTION IF EXISTS public.find_nearby_entries(numeric, numeric, numeric);
DROP FUNCTION IF EXISTS public.find_entries_in_polygon(text);
DROP FUNCTION IF EXISTS public.find_entries_in_buffer(numeric, numeric, numeric);
DROP FUNCTION IF EXISTS public.find_entries_in_buffer_from_entry(bigint, numeric);
DROP FUNCTION IF EXISTS public.get_polygon_area_sq_m(text);
DROP FUNCTION IF EXISTS public.get_entry_buffer_wkt(bigint, numeric);

CREATE INDEX IF NOT EXISTS idx_locations_geom ON public.locations USING gist (geom);

CREATE OR REPLACE FUNCTION public.set_location_geom()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
BEGIN
  IF NEW.lat IS NOT NULL AND NEW.lng IS NOT NULL THEN
    NEW.geom := ST_SetSRID(ST_MakePoint(NEW.lng, NEW.lat), 4326);
  ELSE
    NEW.geom := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_set_geom ON public.locations;
CREATE TRIGGER trg_set_geom
  BEFORE INSERT OR UPDATE OF lat, lng ON public.locations
  FOR EACH ROW
  EXECUTE PROCEDURE public.set_location_geom();

-- 1) PROXIMITY — ST_DWithin (geodesic meters) + exact distance per entry
CREATE OR REPLACE FUNCTION public.find_nearby_entries(
  ref_lat numeric,
  ref_lng numeric,
  radius_meters numeric
)
RETURNS TABLE (
  id bigint,
  created_at timestamptz,
  title text,
  location text,
  notes text,
  lat double precision,
  lng double precision,
  imageurl text,
  visit_date timestamptz,
  is_public boolean,
  rating integer,
  photo_path text,
  distance_meters double precision
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
  SELECT
    l.id,
    l.created_at,
    l.title,
    l.location,
    l.notes,
    l.lat,
    l.lng,
    l.imageurl,
    l.visit_date,
    l.is_public,
    l.rating,
    l.photo_path,
    ST_Distance(
      l.geom::geography,
      ST_SetSRID(ST_MakePoint(ref_lng, ref_lat), 4326)::geography
    ) AS distance_meters
  FROM public.locations AS l
  WHERE l.geom IS NOT NULL
    AND radius_meters > 0
    AND ST_DWithin(
      l.geom::geography,
      ST_SetSRID(ST_MakePoint(ref_lng, ref_lat), 4326)::geography,
      radius_meters
    )
  ORDER BY distance_meters;
$$;

-- 2) GEOFENCING — ST_Covers (point inside your polygon boundary)
CREATE OR REPLACE FUNCTION public.find_entries_in_polygon(polygon_wkt text)
RETURNS SETOF public.locations
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
  WITH fence AS (
    SELECT ST_MakeValid(ST_GeomFromText(polygon_wkt, 4326)) AS poly_geom
  )
  SELECT l.*
  FROM public.locations AS l
  CROSS JOIN fence
  WHERE l.geom IS NOT NULL
    AND fence.poly_geom IS NOT NULL
    AND NOT ST_IsEmpty(fence.poly_geom)
    AND ST_Covers(fence.poly_geom::geography, l.geom::geography);
$$;

-- Area of geofence polygon (m²) for UI feedback
CREATE OR REPLACE FUNCTION public.get_polygon_area_sq_m(polygon_wkt text)
RETURNS double precision
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
  SELECT ST_Area(ST_MakeValid(ST_GeomFromText(polygon_wkt, 4326))::geography);
$$;

-- 3) BUFFER ZONE — ST_Buffer around an EXISTING entry (unique from proximity)
CREATE OR REPLACE FUNCTION public.find_entries_in_buffer_from_entry(
  source_entry_id bigint,
  buffer_meters numeric
)
RETURNS SETOF public.locations
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
  WITH origin AS (
    SELECT geom::geography AS g
    FROM public.locations
    WHERE id = source_entry_id AND geom IS NOT NULL
  ),
  zone AS (
    SELECT ST_Buffer(origin.g, buffer_meters, 'quad_segs=64') AS buf
    FROM origin
  )
  SELECT l.*
  FROM public.locations AS l
  CROSS JOIN zone
  WHERE l.geom IS NOT NULL
    AND buffer_meters > 0
    AND zone.buf IS NOT NULL
    AND l.id <> source_entry_id
    AND ST_Intersects(l.geom::geography, zone.buf);
$$;

-- WKT outline of buffer (draw accurate PostGIS shape on map)
CREATE OR REPLACE FUNCTION public.get_entry_buffer_wkt(
  source_entry_id bigint,
  buffer_meters numeric
)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
  SELECT ST_AsText(
    ST_Buffer(geom::geography, buffer_meters, 'quad_segs=64')::geometry
  )
  FROM public.locations
  WHERE id = source_entry_id AND geom IS NOT NULL AND buffer_meters > 0;
$$;

GRANT EXECUTE ON FUNCTION public.find_nearby_entries(numeric, numeric, numeric) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.find_entries_in_polygon(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_polygon_area_sq_m(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.find_entries_in_buffer_from_entry(bigint, numeric) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_entry_buffer_wkt(bigint, numeric) TO anon, authenticated;
