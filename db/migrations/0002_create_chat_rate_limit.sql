-- chat_rate_limit: the sliding window S7 keys on, one row per bucket (T9).
--
-- ONE ROW PER BUCKET, NOT ONE ROW PER REQUEST, and the reason is atomicity rather than storage. The window
-- contract in lib/chat/ratelimit.ts requires prune, count and conditional insert to be ONE atomic step: with
-- a row per request, two concurrent statements both read nine entries under READ COMMITTED and both insert,
-- so eleven requests get through. With a row per bucket, `insert ... on conflict do update` takes a row lock,
-- the second writer waits for the first to commit, and Postgres then re-evaluates the update against the
-- latest committed version. That is the serialization the contract asks for, and it is the database's
-- guarantee rather than ours.
--
-- `hits` holds the admitted timestamps of the current window as epoch milliseconds, pruned on every write,
-- so it never grows past the limit. Epoch ms and not timestamptz: the pure policy in ratelimit.ts counts in
-- milliseconds, and converting at the boundary would put a second definition of "in the window" in the
-- schema, where a rounding difference would be invisible.
--
-- `admitted` is a PER-STATEMENT OUTPUT SLOT, not persistent state. It exists because `returning` cannot see
-- the row as it was before the update, so the decision has to be written somewhere the same statement can
-- read back. Only the statement that wrote it ever reads it. Do not treat it as a record of anything: the
-- value left behind after a request means nothing to the next one.
--
-- GROWTH. A bucket that stops being used keeps its row, so the table grows by one small row per distinct
-- IPv4 address or IPv6 /64 that ever sends a message, and never shrinks on its own. At portfolio traffic
-- that is kilobytes a year, so no sweep is scheduled here; `delete from chat_rate_limit where hits = '{}' or
-- hits[cardinality(hits)] < <cutoff>` is the whole cleanup if it ever matters.
--
-- The CHECK is not decoration. `bigint[] not null` constrains the ARRAY, never its elements, and a NULL
-- element reaching the adapter used to become a timestamp of zero (`Number(null)` is 0, a perfectly safe
-- integer), which pruned as ancient and quietly lowered the count. The adapter now rejects it; this makes
-- the database refuse to store it in the first place.
create table chat_rate_limit (
  bucket    text primary key,
  hits      bigint[] not null default '{}',
  admitted  boolean not null default false,
  seen_at   timestamptz not null default now(),
  constraint chat_rate_limit_hits_not_null check (array_position(hits, null) is null)
);
