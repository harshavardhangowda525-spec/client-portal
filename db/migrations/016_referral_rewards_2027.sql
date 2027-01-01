-- New Year referral offer: the gift grows with the value of the friend's project and unlocks once that project is paid
-- in full. The friend gets a welcome gift too, and every third paid referral of the year earns a milestone gift.
select set_config('app.role', 'system', false);

-- `referrer_client_id` is the client who holds the gift (the friend for welcome gifts).
alter table referral_gifts add column reason text not null default 'referral' check (reason in ('referral', 'friend', 'milestone'));
alter table referral_gifts add column extra_months int not null default 0 check (extra_months between 0 and 60);   -- free maintenance on top of the gift
alter table referral_gifts add column auto_cancelled boolean not null default false;                              -- cancelled by a refund: comes back when paid again
alter table referral_gifts drop constraint referral_gifts_tier_check;
alter table referral_gifts add constraint referral_gifts_tier_check check (tier in ('basic', 'premium', 't1', 't2', 't3', 't4', 'extra'));
alter table referral_gifts drop constraint referral_gifts_kind_check;
alter table referral_gifts add constraint referral_gifts_kind_check check (kind in ('maintenance_months', 'change_requests', 'upgrades', 'redesign', 'new_website'));
alter table referral_gifts drop constraint referral_gifts_lead_id_key;
alter table referral_gifts add constraint referral_gifts_lead_reason_key unique (lead_id, reason);                -- one gift of each sort per referred client
create unique index referral_gifts_milestone_idx on referral_gifts (referrer_client_id, offer_title) where reason = 'milestone';

insert into app_settings (key, value) values ('referral_rewards', '{
  "enabled": true, "starts_on": "2027-01-01", "ends_on": "2027-03-31", "claim_months": 6, "early_on": true,
  "from": [10000, 20000, 40000, 100000], "months": [0, 1, 2, 3]
}') on conflict (key) do nothing;

-- The Christmas offer ends where this one starts. Referrals that came in before then keep the Christmas gift.
update app_settings set value = value || '{"ends_on": "2026-12-31"}'::jsonb, updated_at = now() where key = 'seasonal_offer' and value->>'ends_on' > '2026-12-31';

select set_config('app.role', '', false);
