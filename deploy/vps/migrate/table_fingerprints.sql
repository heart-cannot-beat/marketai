-- Row count and content hash of every table in the public schema, one
-- "<table> <count> <md5>" line each, sorted. Run as a superuser on both sides
-- of the move (Railway's PostgreSQL 18, the server's 16) and diff: equal lines
-- mean equal rows. The settings pin every input of the rows' text form, and
-- rows are ordered by their bytes, so neither side's collation or time zone
-- changes the hash.
SET TimeZone TO 'UTC';
SET DateStyle TO 'ISO, MDY';
SET IntervalStyle TO 'postgres';
SET extra_float_digits TO 1;
SET bytea_output TO 'hex';
SELECT c.relname || ' ' || x.n || ' ' || x.h
FROM pg_class c
JOIN pg_namespace ns ON ns.oid = c.relnamespace
CROSS JOIN LATERAL (
  SELECT (xpath('/row/n/text()', r))[1]::text AS n,
         (xpath('/row/h/text()', r))[1]::text AS h
  FROM query_to_xml(
    format(
      'SELECT count(*) AS n, md5(coalesce(string_agg(t::text, E''\n'' ORDER BY convert_to(t::text, ''UTF8'')), '''')) AS h FROM public.%I t',
      c.relname),
    false, true, '') AS r
) x
WHERE ns.nspname = 'public' AND c.relkind IN ('r', 'p')
ORDER BY c.relname;
