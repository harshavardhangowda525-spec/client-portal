-- Seasonal referral offer (Christmas & New Year): a gift for the referrer instead of credits, plus the portal's
-- seasonal theme (snow). A referred client who pays their first invoice unlocks one gift for the client who
-- referred them: free maintenance months (basic website) or free change requests (premium website).
select set_config('app.role', 'system', false);

create table referral_gifts (
  id                  uuid primary key default gen_random_uuid(),
  referrer_client_id  uuid not null references client_profiles(id) on delete cascade,
  lead_id             uuid not null unique references leads(id) on delete cascade,     -- one gift per referred client
  referred_client_id  uuid references client_profiles(id) on delete set null,
  payment_id          uuid references payments(id) on delete set null,
  offer_title         text not null check (length(offer_title) <= 120),
  tier                text not null check (tier in ('basic', 'premium')),
  kind                text not null check (kind in ('maintenance_months', 'change_requests')),
  quantity            int not null check (quantity between 1 and 100),
  used                int not null default 0 check (used >= 0),
  status              text not null default 'available' check (status in ('available', 'claimed', 'used', 'expired', 'cancelled')),
  requests            jsonb not null default '[]'::jsonb,    -- what the client asked for, newest last: [{at, text}]
  expires_at          timestamptz not null,
  claimed_at          timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  check (used <= quantity)
);
create index referral_gifts_referrer_idx on referral_gifts (referrer_client_id, created_at desc);
create trigger referral_gifts_updated before update on referral_gifts for each row execute function set_updated_at();
alter table referral_gifts enable row level security;
alter table referral_gifts force row level security;
create policy staff_all on referral_gifts for all using (app_is_staff()) with check (app_is_staff());
create policy client_read on referral_gifts for select using (app_role() = 'client' and referrer_client_id = app_client_id());

insert into app_settings (key, value) values ('seasonal_offer', '{
  "enabled": true, "theme": true, "title": "Christmas gift: refer a friend, unwrap a reward",
  "starts_on": "2026-12-24", "ends_on": "2027-01-31",
  "basic_months": 2, "premium_changes": 5, "premium_from": 15000, "claim_months": 6
}') on conflict (key) do nothing;

select set_config('app.role', '', false);
