-- Forgot password: single-use, short-lived reset links sent by email. Only a SHA-256 of each token is stored.
-- Every request is recorded (also for unknown emails, without a user or token) so requests can be rate-limited.
create table password_resets (
  id          uuid primary key default gen_random_uuid(),
  email       text not null,
  user_id     uuid references users(id) on delete cascade,
  token_hash  text unique,
  expires_at  timestamptz,
  used_at     timestamptz,
  ip          text,
  created_at  timestamptz not null default now()
);
create index password_resets_email_idx on password_resets (lower(email), created_at desc);
create index password_resets_ip_idx on password_resets (ip, created_at desc);

-- Only the server (system role) reads or writes reset rows; clients and admins never see them.
alter table password_resets enable row level security;
alter table password_resets force row level security;
create policy system_all on password_resets for all using (app_role() = 'system') with check (app_role() = 'system');
