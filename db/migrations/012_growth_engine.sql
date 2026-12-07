-- Infinity Growth Engine: Infinity Credits (service-only loyalty credits), Silver/Gold/Platinum tiers, coupons,
-- 10-day offer campaigns with reminders, follow-ups and web push subscriptions.
-- Credits are never cash: 1 credit = ₹1 off eligible Infinity services, at most a configured share of one bill.
-- Replaces the fixed referral reward campaigns from 010: approved rewards become credits, nothing is lost.

select set_config('app.role', 'system', false);

-- ---------------------------------------------------------------------------
-- Settings (editable in Admin → Growth engine)
-- ---------------------------------------------------------------------------
insert into app_settings (key, value) values ('growth_engine', '{
  "enabled": true,
  "tiers": [
    {"key": "silver",   "name": "Silver",   "percent": 5,  "min_referrals": 0,  "benefits": "Referral credits on every referred project"},
    {"key": "gold",     "name": "Gold",     "percent": 7,  "min_referrals": 3,  "benefits": "Higher credits and early access to offers"},
    {"key": "platinum", "name": "Platinum", "percent": 10, "min_referrals": 10, "benefits": "Highest credits, priority support and exclusive offers"}
  ],
  "cap_per_referral": 5000,
  "pending_days": 14,
  "expiry_months": 12,
  "max_bill_percent": 50,
  "welcome": {"enabled": true, "percent": 10, "max_discount": 10000, "days": 10},
  "offer_messages_per_week": 2,
  "approve_messages": false,
  "follow_ups": {"no_demo_days": 2, "quote_unanswered_days": 3, "coupon_expiring_days": 2, "unused_credits_days": 30, "expiring_credits_days": 30}
}') on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- Client preferences and tier
-- ---------------------------------------------------------------------------
alter table client_profiles add column show_name_to_referrals boolean not null default false;
alter table client_profiles add column growth_tier text not null default 'silver' check (growth_tier in ('silver', 'gold', 'platinum'));
alter table client_profiles add column notify_push boolean not null default true;
alter table client_profiles add column offers_on_login boolean not null default true;
alter table client_profiles add column offers_opt_out boolean not null default false;   -- no offer reminders at all

-- Credits redeemed against an invoice are recorded as a confirmed payment with method 'credits'
-- (excluded from revenue, conversion and reward calculations).
alter table payments drop constraint payments_method_check;
alter table payments add constraint payments_method_check check (method in ('bank_transfer', 'upi', 'cash', 'cheque', 'card_offline', 'razorpay', 'other', 'credits'));

-- ---------------------------------------------------------------------------
-- Credits: redemption requests and the ledger (balances are always derived from the ledger)
-- ---------------------------------------------------------------------------
create table credit_redemptions (
  id            uuid primary key default gen_random_uuid(),
  client_id     uuid not null references client_profiles(id) on delete cascade,
  service_id    uuid references service_catalog(id) on delete set null,
  invoice_id    uuid references invoices(id) on delete set null,
  requested     int not null check (requested > 0),
  applied       int check (applied > 0),
  note          text check (length(note) <= 1000),
  status        text not null default 'requested' check (status in ('requested', 'confirmed', 'rejected', 'cancelled')),
  payment_id    uuid references payments(id) on delete set null,
  decided_by    uuid references users(id) on delete set null,
  decided_at    timestamptz,
  decision_note text check (length(decision_note) <= 1000),
  created_by    uuid references users(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index credit_redemptions_client_idx on credit_redemptions (client_id, created_at desc);
create trigger credit_redemptions_updated before update on credit_redemptions for each row execute function set_updated_at();

create table credit_ledger (
  id            uuid primary key default gen_random_uuid(),
  client_id     uuid not null references client_profiles(id) on delete cascade,
  kind          text not null check (kind in ('earn', 'redeem', 'expire', 'reverse', 'adjust')),
  status        text not null check (status in ('pending', 'approved', 'held', 'redeemed', 'released', 'reversed', 'expired', 'final')),
  amount        int not null check (amount <> 0),          -- positive adds credits, negative removes them
  remaining     int check (remaining >= 0),               -- earn/adjust rows: credits not yet spent or expired
  lead_id       uuid references leads(id) on delete set null,
  payment_id    uuid references payments(id) on delete set null,
  redemption_id uuid references credit_redemptions(id) on delete set null,
  earn_id       uuid references credit_ledger(id) on delete set null,
  tier          text,
  percent       numeric(5,2),
  base_amount   numeric(14,2),
  note          text check (length(note) <= 500),
  approve_after timestamptz,
  approved_at   timestamptz,
  expires_at    timestamptz,
  created_by    uuid references users(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create unique index credit_ledger_earn_payment_idx on credit_ledger (payment_id) where kind = 'earn';
create index credit_ledger_client_idx on credit_ledger (client_id, kind, status);
create index credit_ledger_due_idx on credit_ledger (status, approve_after) where status = 'pending';
create trigger credit_ledger_updated before update on credit_ledger for each row execute function set_updated_at();
-- The ledger is append-only: rows change status but are never deleted.
create or replace function forbid_delete() returns trigger language plpgsql as $$
begin raise exception 'rows in % cannot be deleted', tg_table_name; end $$;
create trigger credit_ledger_no_delete before delete on credit_ledger for each row execute function forbid_delete();

-- ---------------------------------------------------------------------------
-- Coupons and offer campaigns
-- ---------------------------------------------------------------------------
create table offer_campaigns (
  id               uuid primary key default gen_random_uuid(),
  name             text not null check (length(name) between 1 and 120),
  audience         text not null default 'clients' check (audience in ('clients', 'website_without_seo', 'gold_platinum', 'prospects')),
  starts_on        date not null,
  duration_days    int not null default 10 check (duration_days between 1 and 60),
  reminder_days    int[] not null default '{1,5,8,9}',
  channels         text[] not null default '{portal,email,push}',
  title            text not null check (length(title) between 1 and 120),
  message          text not null check (length(message) between 1 and 1000),
  require_approval boolean not null default false,
  status           text not null default 'active' check (status in ('draft', 'active', 'ended', 'cancelled')),
  created_by       uuid references users(id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create trigger offer_campaigns_updated before update on offer_campaigns for each row execute function set_updated_at();

create table coupons (
  id                  uuid primary key default gen_random_uuid(),
  code                text not null unique check (code ~ '^[A-Z0-9-]{4,40}$'),
  name                text not null check (length(name) between 1 and 120),
  kind                text not null check (kind in ('welcome', 'referral', 'service', 'loyalty', 'limited')),
  percent             numeric(5,2) check (percent > 0 and percent <= 100),
  amount              int check (amount > 0),
  max_discount        int check (max_discount > 0),
  min_purchase        int not null default 0 check (min_purchase >= 0),
  service_id          uuid references service_catalog(id) on delete set null,
  audience            text not null default 'clients' check (audience in ('everyone', 'clients', 'prospects', 'single_client', 'single_lead')),
  client_id           uuid references client_profiles(id) on delete cascade,
  lead_id             uuid references leads(id) on delete cascade,
  campaign_id         uuid references offer_campaigns(id) on delete set null,
  starts_at           timestamptz not null default now(),
  ends_at             timestamptz,
  max_uses            int check (max_uses > 0),
  max_uses_per_client int not null default 1 check (max_uses_per_client > 0),
  stackable           boolean not null default false,
  is_active           boolean not null default true,
  created_by          uuid references users(id) on delete set null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  check ((percent is not null) <> (amount is not null)),
  check (ends_at is null or ends_at > starts_at)
);
create unique index coupons_welcome_lead_idx on coupons (lead_id) where kind = 'welcome';
create trigger coupons_updated before update on coupons for each row execute function set_updated_at();

create table coupon_redemptions (
  id          uuid primary key default gen_random_uuid(),
  coupon_id   uuid not null references coupons(id) on delete cascade,
  client_id   uuid references client_profiles(id) on delete set null,
  lead_id     uuid references leads(id) on delete set null,
  invoice_id  uuid references invoices(id) on delete set null,
  proposal_id uuid references proposals(id) on delete set null,
  purchase    numeric(14,2) not null check (purchase > 0),
  discount    numeric(14,2) not null check (discount > 0),
  applied_by  uuid references users(id) on delete set null,
  created_at  timestamptz not null default now()
);
create unique index coupon_redemptions_invoice_idx on coupon_redemptions (invoice_id) where invoice_id is not null;
create unique index coupon_redemptions_proposal_idx on coupon_redemptions (proposal_id) where proposal_id is not null;

create table campaign_recipients (
  campaign_id uuid not null references offer_campaigns(id) on delete cascade,
  client_id   uuid not null references client_profiles(id) on delete cascade,
  coupon_id   uuid references coupons(id) on delete set null,
  status      text not null default 'active' check (status in ('active', 'redeemed', 'opted_out', 'expired')),
  created_at  timestamptz not null default now(),
  primary key (campaign_id, client_id)
);

create table campaign_messages (
  id          uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references offer_campaigns(id) on delete cascade,
  client_id   uuid not null references client_profiles(id) on delete cascade,
  day         int not null,
  status      text not null check (status in ('pending_approval', 'sent', 'skipped', 'failed')),
  reason      text,
  created_at  timestamptz not null default now(),
  unique (campaign_id, client_id, day)
);

-- ---------------------------------------------------------------------------
-- Follow-ups (one row per follow-up actually sent or queued; dedupe by key)
-- ---------------------------------------------------------------------------
create table follow_up_log (
  id          uuid primary key default gen_random_uuid(),
  dedupe_key  text not null unique,
  kind        text not null,
  client_id   uuid references client_profiles(id) on delete cascade,
  lead_id     uuid references leads(id) on delete cascade,
  status      text not null check (status in ('sent', 'skipped', 'pending_approval', 'failed')),
  detail      text,
  created_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Web push: one row per browser/device; notifications remember whether push was attempted
-- ---------------------------------------------------------------------------
create table push_subscriptions (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references users(id) on delete cascade,
  endpoint     text not null unique check (endpoint ~ '^https://'),
  p256dh       text not null,
  auth         text not null,
  user_agent   text check (length(user_agent) <= 300),
  failures     int not null default 0,
  created_at   timestamptz not null default now(),
  last_used_at timestamptz
);
create index push_subscriptions_user_idx on push_subscriptions (user_id);
alter table notifications add column push_state text not null default 'none' check (push_state in ('none', 'pending', 'sent', 'skipped'));
create index notifications_push_idx on notifications (push_state, created_at) where push_state = 'pending';

-- Public AI consultant on referral pages: stateless (no messages stored), rate-limited per hashed IP per day.
create table public_consult_usage (
  ip_hash text not null,
  day     date not null,
  count   int not null default 0,
  primary key (ip_hash, day)
);

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['credit_redemptions', 'credit_ledger', 'offer_campaigns', 'coupons', 'coupon_redemptions',
                           'campaign_recipients', 'campaign_messages', 'follow_up_log', 'push_subscriptions', 'public_consult_usage'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy staff_all on %I for all using (app_is_staff()) with check (app_is_staff())', t);
  end loop;
end $$;
create policy client_read on credit_ledger for select using (app_role() = 'client' and client_id = app_client_id());
create policy client_read on credit_redemptions for select using (app_role() = 'client' and client_id = app_client_id());
create policy client_read on coupons for select using (app_role() = 'client' and is_active and (audience in ('everyone', 'clients') or client_id = app_client_id()));
create policy client_read on coupon_redemptions for select using (app_role() = 'client' and client_id = app_client_id());
create policy client_read on campaign_recipients for select using (app_role() = 'client' and client_id = app_client_id());
create policy client_read on offer_campaigns for select using (app_role() = 'client' and exists
  (select 1 from campaign_recipients r where r.campaign_id = id and r.client_id = app_client_id()));
create policy own_rows on push_subscriptions for select using (user_id = app_uid());

-- ---------------------------------------------------------------------------
-- Replace fixed reward campaigns with credits (no client loses anything)
-- ---------------------------------------------------------------------------
insert into credit_ledger (client_id, kind, status, amount, remaining, lead_id, note, approve_after, approved_at, expires_at)
select r.client_id, 'earn',
       case when r.status = 'approved' then 'approved' else 'pending' end,
       greatest(1, round(r.reward_value)::int),
       greatest(1, round(r.reward_value)::int),
       r.lead_id, 'Converted from referral reward: ' || r.reward_text,
       case when r.status = 'eligible' then now() + interval '14 days' end,
       case when r.status = 'approved' then now() end,
       case when r.status = 'approved' then now() + interval '12 months' end
from referral_rewards r where r.status in ('eligible', 'approved') and r.reward_value > 0;
update referral_campaigns set is_active = false where is_active;

select set_config('app.role', '', false);

-- AI proposal drafts are logged like other AI calls.
alter table resolve_ai_logs drop constraint resolve_ai_logs_operation_check;
alter table resolve_ai_logs add constraint resolve_ai_logs_operation_check check (operation in
  ('clarify', 'transcribe', 'briefing', 'gap_check', 'daily_summary', 'feedback_summary', 'lead_qualify', 'follow_up_draft', 'referral_insights', 'advisor', 'proposal_draft'));
