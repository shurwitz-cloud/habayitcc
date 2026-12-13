-- Private single-use registration invite links (no-payment registration for
-- families who already paid off-site, e.g. by Zelle). Token is the link secret.
create table if not exists public.registration_invites (
  token text primary key,
  program text not null,
  recipient_email text not null,
  recipient_name text,
  note text,
  expires_at timestamptz not null,
  used_at timestamptz,
  -- one-time email verification code (hashed), short-lived
  code_hash text,
  code_expires_at timestamptz,
  code_attempts integer not null default 0,
  created_at timestamptz not null default now()
);

alter table public.registration_invites enable row level security;

-- No public policies: reads/writes go through the service-role admin client only.
