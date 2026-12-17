-- Opt-in: the local workerd proof of concept's outbox of turn signals (see signals.ts).
-- Refuse a Node database or a different installation's SQLite volume.
CREATE TABLE workerd_store (
	singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
	id uuid NOT NULL DEFAULT gen_random_uuid()
);

CREATE TABLE workerd_signal (
	execution_id text NOT NULL,
	deferred_name text NOT NULL,
	-- The deferred's success value, encoded with its schema's JSON codec.
	value jsonb NOT NULL,
	-- How many times a drainer has claimed the row; a claim's lease token.
	attempts integer NOT NULL DEFAULT 0,
	next_attempt_at timestamptz NOT NULL DEFAULT now(),
	created_at timestamptz NOT NULL DEFAULT now(),
	PRIMARY KEY (execution_id, deferred_name)
);

CREATE INDEX workerd_signal_next_attempt_at ON workerd_signal (next_attempt_at, created_at);
