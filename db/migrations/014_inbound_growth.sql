-- Inbound growth: a public enquiry page (/start), a free website check, where each lead came from,
-- and the client-count goal shown on the admin dashboard.
select set_config('app.role', 'system', false);

-- Where a lead came from: 'instagram', 'google', 'badge' (a client's website footer), 'website_check', …
alter table leads add column channel text check (channel ~ '^[a-z0-9_-]{1,40}$');
alter table leads add column website_check_id uuid;
create index leads_channel_idx on leads (channel, created_at desc) where channel is not null;

-- Free website check: one row per check, for rate limiting and for the lead's context. No IP is stored (daily hash only).
create table website_checks (
  id          uuid primary key default gen_random_uuid(),
  url         text not null check (length(url) <= 500),
  host        text not null check (length(host) <= 255),
  score       int check (score between 0 and 100),
  results     jsonb not null default '[]'::jsonb,
  error       text check (length(error) <= 300),
  visitor     text not null,
  created_at  timestamptz not null default now()
);
create index website_checks_visitor_idx on website_checks (visitor, created_at desc);
alter table leads add constraint leads_website_check_fk foreign key (website_check_id) references website_checks(id) on delete set null;
alter table website_checks enable row level security;
alter table website_checks force row level security;
create policy staff_all on website_checks for all using (app_is_staff()) with check (app_is_staff());

-- The client goal on the admin dashboard (editable there).
insert into app_settings (key, value) values ('growth_goal', '{"target": 32, "by": "2027-01-31"}') on conflict (key) do nothing;

select set_config('app.role', '', false);
