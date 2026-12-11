import { cache } from "react";
import { withDb, assertAdmin, getProjectFor, type Actor, type ProjectRow, type Tx } from "./core";
import { computeProgress, isOverdue, todayISO } from "@/lib/progress";
import { forbidden, notFound } from "@/lib/errors";
import { getBillingInTx } from "./billing";
import { getPaymentDetails } from "./maintenance";
import { getGrowthSettings, recommend, type Service } from "./marketplace";
import type { Milestone } from "./milestones";

async function milestonesOf(tx: Tx, projectId: string) {
  return tx<Milestone[]>`select * from milestones where project_id = ${projectId} order by position`;
}

function milestoneSummary(ms: Milestone[]) {
  const today = todayISO();
  const current = ms.find((m) => m.status === "in_progress") ?? ms.find((m) => m.status === "awaiting_client") ?? ms.find((m) => m.status === "blocked");
  const next = ms.find((m) => m.status !== "completed" && m !== current && m.position > (current?.position ?? 0)) ?? null;
  return {
    progress: computeProgress(ms),
    current: current ?? null,
    next,
    completedCount: ms.filter((m) => m.status === "completed").length,
    total: ms.length,
    overdue: ms.filter((m) => isOverdue(m, today)),
  };
}

export type PendingAction = { kind: "proposal" | "approval" | "preview" | "invoice"; id: string; title: string; detail?: string | null; due?: string | null; href: string };

async function pendingClientActions(tx: Tx, projectId: string): Promise<PendingAction[]> {
  const rows = await tx<{ ord: number; kind: PendingAction["kind"]; id: string; title: string; detail: string | null; due: string | null; href: string }[]>`
    select * from (
      select 1 as ord, 'proposal'::text as kind, p.id,
        'Review proposal ' || p.number || case when l.version_no > 1 then ' v' || l.version_no else '' end as title,
        null::text as detail, l.valid_until as due, '/portal/proposals/' || p.id as href, p.created_at as sort_at
      from projects pr
      join proposals p on p.client_id = pr.client_id and (p.project_id = pr.id or p.project_id is null)
      join (
        select distinct on (proposal_id) proposal_id, version_no, status, valid_until
        from proposal_versions where status <> 'draft'
        order by proposal_id, version_no desc
      ) l on l.proposal_id = p.id
      where pr.id = ${projectId} and p.cancelled_at is null and l.status in ('sent', 'viewed') and l.valid_until >= current_date
      union all
      select 2, 'approval', a.id, a.title, a.description, a.due_date,
        '/portal/' || ${projectId} || '#action-' || a.id, a.created_at
      from approval_requests a where a.project_id = ${projectId} and a.status = 'pending'
      union all
      select 3, 'preview', pv.id, 'Review website preview v' || pv.version_no, null, null::date,
        '/portal/' || ${projectId} || '/preview', pv.published_at
      from (select id, version_no, published_at from previews where project_id = ${projectId} and status = 'ready_for_review' order by version_no desc limit 1) pv
      union all
      select 4, 'invoice', i.id, 'Invoice ' || i.number || ' awaiting payment', null, i.due_date,
        '/portal/' || ${projectId} || '/payments', coalesce(i.due_date::timestamptz, '9999-12-31'::timestamptz)
      from invoices i where i.project_id = ${projectId} and i.status in ('issued', 'partially_paid')
    ) x order by ord, sort_at`;
  return rows.map(({ kind, id, title, detail, due, href }) => ({ kind, id, title, detail, due, href }));
}

export type ClientProjectItem = { id: string; name: string; project_type: string; status: string; business_name: string };

export const clientProjects = cache(async (actor: Actor): Promise<ClientProjectItem[]> => {
  return withDb(actor, (tx) => tx<ClientProjectItem[]>`
    select p.id, p.name, p.project_type, p.status, c.business_name from projects p join client_profiles c on c.id = p.client_id
    where ${actor.role === "client" ? tx`exists (select 1 from project_members m where m.project_id = p.id and m.user_id = ${actor.userId})` : tx`true`}
    order by p.created_at desc`);
});

/**
 * Single-query shell summary shared by ProjectLayout, ProposalsLayout, GrowLayout, ReferralsLayout and ClientShell.
 * Deduplicated per RSC render via React.cache() so layout + shell only hit Postgres once in a single query.
 */
export const getClientShellSummary = cache(async (actor: Actor, projectId?: string) => {
  const validPid = projectId && /^[0-9a-f-]{36}$/i.test(projectId) ? projectId : null;
  return withDb(actor, async (tx) => {
    const [row] = await tx<{
      projects: ClientProjectItem[];
      unread_notes: number;
      unread_msgs: number;
      awaiting_proposals: number;
    }[]>`
      select
        coalesce((
          select json_agg(row_to_json(pr) order by pr.created_at desc)
          from (
            select p.id, p.name, p.project_type, p.status, c.business_name, p.created_at
            from projects p join client_profiles c on c.id = p.client_id
            where ${actor.role === "client" ? tx`exists (select 1 from project_members m where m.project_id = p.id and m.user_id = ${actor.userId})` : tx`true`}
          ) pr
        ), '[]'::json) as projects,
        (select count(*)::int from notifications where user_id = ${actor.userId} and read_at is null) as unread_notes,
        ${validPid ? tx`(
          select count(*)::int from comments c
          where c.project_id = ${validPid} and c.target_type = 'thread' and c.author_id is distinct from ${actor.userId}
            and c.created_at > coalesce((select last_read_messages_at from project_members where project_id = ${validPid} and user_id = ${actor.userId}), '-infinity')
            ${actor.role === "admin" ? tx`and exists (select 1 from users u where u.id = c.author_id and u.role = 'client')` : tx``}
        )` : tx`0`} as unread_msgs,
        (
          select count(*)::int
          from proposals p
          join (
            select distinct on (proposal_id) proposal_id, status, valid_until
            from proposal_versions
            ${actor.role === "client" && actor.clientId ? tx`where client_id = ${actor.clientId} and status not in ('draft', 'ready')` : tx``}
            order by proposal_id, version_no desc
          ) l on l.proposal_id = p.id
          where p.cancelled_at is null
            ${actor.role === "client" && actor.clientId ? tx`and p.client_id = ${actor.clientId}` : tx``}
            and l.status in ('sent', 'viewed')
            and l.valid_until >= current_date
        ) as awaiting_proposals`;
    return {
      projects: row?.projects ?? [],
      unreadNotes: row?.unread_notes ?? 0,
      unreadMsgs: row?.unread_msgs ?? 0,
      awaitingProposals: row?.awaiting_proposals ?? 0,
    };
  });
});

/** Single-query admin shell badge counts (notifications + open resolve actions). */
export const getAdminShellSummary = cache(async (actor: Actor) => {
  return withDb(actor, async (tx) => {
    try {
      const [r] = await tx<{ unread: number; resolve_count: number }[]>`
        select
          (select count(*)::int from notifications where user_id = ${actor.userId} and read_at is null) as unread,
          (select count(*)::int from resolve_action_items where status <> 'done') as resolve_count`;
      return { unread: r?.unread ?? 0, resolveCount: r?.resolve_count ?? 0 };
    } catch {
      const [r] = await tx<{ unread: number }[]>`
        select count(*)::int as unread from notifications where user_id = ${actor.userId} and read_at is null`;
      return { unread: r?.unread ?? 0, resolveCount: 0 };
    }
  });
});

async function projectOverviewInTx(tx: Tx, actor: Actor, projectId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(projectId)) throw notFound("Project not found.");
  const [head] = await tx<(ProjectRow & {
    c_business_name: string; c_owner_name: string; c_email: string; c_phone: string | null;
    c_business_category: string | null; c_portal_access_revoked_at: Date | null; c_hide_recommendations: boolean | null;
    m_name: string | null; m_email: string | null;
    primary_proposal_id: string | null;
  })[]>`
    select p.*,
      c.business_name as c_business_name, c.owner_name as c_owner_name, c.email as c_email,
      c.phone as c_phone, c.business_category as c_business_category, c.portal_access_revoked_at as c_portal_access_revoked_at,
      to_jsonb(c)->>'hide_recommendations' as c_hide_recommendations,
      u.name as m_name, u.email as m_email,
      (
        select pr.id from proposals pr
        join (select distinct on (proposal_id) proposal_id, status from proposal_versions where status <> 'draft' order by proposal_id, version_no desc) lv
          on lv.proposal_id = pr.id
        where pr.client_id = p.client_id and pr.cancelled_at is null
          and (pr.project_id = p.id or (pr.project_id is null and lv.status in ('sent', 'viewed', 'changes_requested')))
        order by (pr.project_id = p.id) desc, pr.created_at desc
        limit 1
      ) as primary_proposal_id
    from projects p
    join client_profiles c on c.id = p.client_id
    left join users u on u.id = p.project_manager_id
    where p.id = ${projectId}`;
  if (!head) throw notFound("Project not found.");
  if (actor.role === "client" && head.client_id !== actor.clientId) throw forbidden();

  const {
    c_business_name, c_owner_name, c_email, c_phone, c_business_category, c_portal_access_revoked_at, c_hide_recommendations,
    m_name, m_email, primary_proposal_id, ...project
  } = head;
  const client = {
    business_name: c_business_name, owner_name: c_owner_name, email: c_email, phone: c_phone,
    business_category: c_business_category, portal_access_revoked_at: c_portal_access_revoked_at,
  };
  const manager = m_name && m_email ? { name: m_name, email: m_email } : null;

  const ms = await milestonesOf(tx, projectId);
  const [latestUpdate] = await tx<{ id: string; title: string; body: string | null; created_at: Date; kind: string }[]>`
    select id, title, body, created_at, kind from project_updates where project_id = ${projectId}
    ${actor.role === "client" ? tx`and visibility = 'client'` : tx``} order by created_at desc limit 1`;
  const [latestPreview] = await tx<{ id: string; version_no: number; url: string; status: string }[]>`
    select id, version_no, url, status from previews where project_id = ${projectId} order by version_no desc limit 1`;
  const pendingActions = await pendingClientActions(tx, projectId);

  return {
    project: project as ProjectRow, client, manager,
    milestones: ms, ...milestoneSummary(ms),
    latestUpdate: latestUpdate ?? null, latestPreview: latestPreview ?? null,
    pendingActions,
    primaryProposalId: primary_proposal_id,
    hideRecommendations: String(c_hide_recommendations) === "true",
  };
}

export async function projectOverview(actor: Actor, projectId: string) {
  return withDb(actor, (tx) => projectOverviewInTx(tx, actor, projectId));
}

export async function adminDashboard(actor: Actor) {
  assertAdmin(actor);
  return withDb(actor, async (tx) => {
    const today = todayISO();
    const projects = await tx<{ id: string; name: string; status: string; current_stage: string | null; target_delivery_date: string | null;
      business_name: string; client_id: string; is_sample: boolean }[]>`
      select p.id, p.name, p.status, p.current_stage, p.target_delivery_date, c.business_name, p.client_id, p.is_sample
      from projects p join client_profiles c on c.id = p.client_id order by p.updated_at desc`;
    const ms = await tx<(Milestone & { project_id: string })[]>`select * from milestones order by project_id, position`;
    const waiting = await tx<{ project_id: string; n: number }[]>`
      select project_id, count(*)::int as n from approval_requests where status = 'pending' group by project_id`;
    const quotesOut = await tx<{ project_id: string; n: number }[]>`
      select p.project_id, count(*)::int as n from proposal_versions v join proposals p on p.id = v.proposal_id
      where p.project_id is not null and p.cancelled_at is null and v.status in ('sent', 'viewed') and v.valid_until >= current_date group by p.project_id`;
    const changeReqs = await tx<{ project_id: string | null; id: string; proposal_id: string; number: string; client_response_note: string | null; business_name: string }[]>`
      select p.project_id, v.id, v.proposal_id, p.number, v.client_response_note, c.business_name
      from proposal_versions v join proposals p on p.id = v.proposal_id join client_profiles c on c.id = p.client_id
      where v.status = 'changes_requested' and p.cancelled_at is null
        and not exists (select 1 from proposal_versions n where n.proposal_id = v.proposal_id and n.version_no > v.version_no)`;
    const accepted = await tx<{ id: string; name: string; business_name: string }[]>`
      select p.id, p.name, c.business_name from projects p join client_profiles c on c.id = p.client_id where p.status = 'quotation_accepted'`;
    const overdueInvoices = await tx<{ id: string; project_id: string; number: string; amount: number; due_date: string; project_name: string }[]>`
      select i.id, i.project_id, i.number, i.amount, i.due_date, p.name as project_name from invoices i join projects p on p.id = i.project_id
      where i.status in ('issued', 'partially_paid') and i.due_date < current_date order by i.due_date`;
    const [money] = await tx<{ received: number; pending: number; outstanding: number }[]>`
      select coalesce((select sum(amount) from payments where status = 'confirmed' and method <> 'credits'), 0) as received,
             coalesce((select sum(amount) from payments where status = 'pending'), 0) as pending,
             coalesce((select sum(i.amount - coalesce((select sum(p.amount) from payments p where p.invoice_id = i.id and p.status = 'confirmed'), 0))
                       from invoices i where i.status in ('issued', 'partially_paid')), 0) as outstanding`;
    const pendingPayments = await tx<{ id: string; project_id: string; amount: number; method: string; reference: string | null; project_name: string }[]>`
      select pm.id, pm.project_id, pm.amount, pm.method, pm.reference, p.name as project_name
      from payments pm join projects p on p.id = pm.project_id where pm.status = 'pending' order by pm.created_at`;
    const activity = await tx<{ id: number; action: string; entity_type: string; created_at: Date; actor_name: string | null; actor_role: string | null; project_id: string | null; project_name: string | null; data: Record<string, unknown> }[]>`
      select a.id, a.action, a.entity_type, a.created_at, u.name as actor_name, a.actor_role, a.project_id, p.name as project_name, a.data
      from audit_logs a left join users u on u.id = a.actor_id left join projects p on p.id = a.project_id
      order by a.created_at desc limit 15`;
    const rows = projects.map((p) => {
      const pm = ms.filter((m) => m.project_id === p.id);
      const s = milestoneSummary(pm);
      return {
        ...p, progress: s.progress, overdueCount: s.overdue.length, currentMilestone: s.current?.title ?? null,
        awaitingClient: (waiting.find((w) => w.project_id === p.id)?.n ?? 0) + (quotesOut.find((q) => q.project_id === p.id)?.n ?? 0),
        deliveryOverdue: !!p.target_delivery_date && p.target_delivery_date < today && !["completed", "cancelled", "declined"].includes(p.status),
      };
    });
    const overdueMilestones = ms.filter((m) => isOverdue(m, today) && rows.find((r) => r.id === m.project_id && !["completed", "cancelled", "declined", "on_hold"].includes(r.status)))
      .map((m) => ({ ...m, project_name: rows.find((r) => r.id === m.project_id)?.name ?? "" }));
    return { projects: rows, overdueMilestones, changeReqs, accepted, overdueInvoices, money, pendingPayments, activity };
  });
}

export async function projectActivity(actor: Actor, projectId: string) {
  assertAdmin(actor);
  return withDb(actor, async (tx) => {
    await getProjectFor(tx, actor, projectId);
    return tx<{ id: number; action: string; entity_type: string; entity_id: string | null; data: Record<string, unknown>; created_at: Date; actor_name: string | null; actor_role: string | null; ip: string | null }[]>`
      select a.id, a.action, a.entity_type, a.entity_id, a.data, a.created_at, u.name as actor_name, a.actor_role, a.ip
      from audit_logs a left join users u on u.id = a.actor_id where a.project_id = ${projectId} order by a.created_at desc limit 300`;
  });
}

export async function internalNotes(actor: Actor, projectId: string) {
  assertAdmin(actor);
  return withDb(actor, (tx) => tx<{ id: string; body: string; created_at: Date; author: string | null }[]>`
    select n.id, n.body, n.created_at, u.name as author from project_internal_notes n left join users u on u.id = n.author_id
    where n.project_id = ${projectId} order by n.created_at desc`);
}

export async function deliveryLog(actor: Actor) {
  assertAdmin(actor);
  return withDb(actor, (tx) => tx<{ id: string; channel: string; recipient: string; subject: string | null; purpose: string; status: string; error: string | null; created_at: Date }[]>`
    select * from message_deliveries order by created_at desc limit 50`);
}

export async function databaseSecurityStatus(actor: Actor) {
  assertAdmin(actor);
  return withDb(actor, async (tx) => {
    const [r] = await tx<{ rolsuper: boolean; rolbypassrls: boolean }[]>`select rolsuper, rolbypassrls from pg_roles where rolname = current_user`;
    const [t] = await tx<{ total: number; forced: number }[]>`
      select count(*)::int as total, count(*) filter (where relforcerowsecurity and relrowsecurity)::int as forced
      from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and relname <> 'schema_migrations'`;
    const [s] = await tx<{ n: number }[]>`select count(*)::int as n from client_profiles where is_sample`;
    return { rlsEnforced: !r.rolsuper && !r.rolbypassrls, tablesForced: t.forced, tablesTotal: t.total, sampleClients: s.n };
  });
}

export type ActivityItem = { at: Date; title: string; meta: string; tone: "blue" | "green" | "violet" | "amber" };

async function clientActivityInTx(tx: Tx, actor: Actor, projectId: string, limit = 8, skipProjectCheck = false): Promise<ActivityItem[]> {
  if (!skipProjectCheck) await getProjectFor(tx, actor, projectId);
  return tx<{ at: Date; title: string; meta: string; tone: ActivityItem["tone"] }[]>`
    select * from (
      select completed_at as at, 'Milestone completed: ' || title as title, 'Project progress' as meta, 'green' as tone
        from milestones where project_id = ${projectId} and status = 'completed' and completed_at is not null
      union all
      select coalesce(confirmed_at, created_at), 'Payment of ₹' || to_char(amount, 'FM99,99,99,990') || ' confirmed', coalesce('Receipt ' || receipt_number, 'Payment'), 'green'
        from payments where project_id = ${projectId} and status = 'confirmed'
      union all
      select published_at, 'Version ' || version_no || ' shared for review', coalesce(title, 'Website preview'), 'blue'
        from previews where project_id = ${projectId}
      union all
      select reviewed_at, case status when 'approved' then 'You approved version ' || version_no else 'Your feedback on version ' || version_no || ' was received' end, 'Review Studio', 'violet'
        from previews where project_id = ${projectId} and reviewed_at is not null
      union all
      select a.accepted_at, 'Proposal ' || p.number || ' accepted', 'Signed by ' || a.signer_name, 'amber'
        from proposal_acceptances a join proposals p on p.id = a.proposal_id where p.project_id = ${projectId}
      union all
      select created_at, title, 'Project update', 'blue'
        from project_updates where project_id = ${projectId} ${actor.role === "client" ? tx`and visibility = 'client'` : tx``}
    ) x where at is not null order by at desc limit ${limit}`;
}

/** Client-safe activity timeline built only from records the client may see (RLS still applies). */
export async function clientActivity(actor: Actor, projectId: string, limit = 8): Promise<ActivityItem[]> {
  return withDb(actor, (tx) => clientActivityInTx(tx, actor, projectId, limit));
}

/**
 * Unified single-connection loader for `/portal/[projectId]` (Overview).
 * Replaces 7 separate database transactions (and 50+ sequential round-trips) with a single transaction
 * plus cached agency payment/growth settings.
 */
export async function clientProjectHome(actor: Actor, projectId: string) {
  const [pd, growth] = await Promise.all([
    getPaymentDetails(),
    getGrowthSettings().catch(() => ({ advisor_enabled: true, advisor_retention_days: 90, recommendations_enabled: false, showcase_enabled: true })),
  ]);
  const bundle = await withDb(actor, async (tx) => {
    const o = await projectOverviewInTx(tx, actor, projectId);
    const [activity, billing] = await Promise.all([
      clientActivityInTx(tx, actor, projectId, 8, true),
      getBillingInTx(tx, actor, projectId, { skipProjectCheck: true }),
    ]);

    let askFeedback = false;
    try {
      const [fbRow] = await tx<{ status: string; has_fb: boolean }[]>`
        select w.status, exists (select 1 from project_feedback f where f.workflow_id = w.id) as has_fb
        from referral_workflows w where w.project_id = ${projectId}`;
      askFeedback = fbRow?.status === "awaiting_feedback" && !fbRow.has_fb;
    } catch { /* optional referral tables */ }

    let rec: { service: Service; reason: string } | null = null;
    if (actor.role === "client" && actor.clientId && growth.recommendations_enabled && !o.hideRecommendations && o.client.business_category) {
      try {
        const services = await tx<Service[]>`select * from service_catalog where is_active order by position, name`;
        const [meta] = await tx<{ open_ids: string[]; project_types: string[]; has_maint: boolean }[]>`
          select
            coalesce((select array_agg(service_id::text) from service_inquiries where client_id = ${actor.clientId} and status in ('received', 'in_review')), '{}') as open_ids,
            coalesce((select array_agg(distinct project_type) from projects where client_id = ${actor.clientId} and status <> 'cancelled'), '{}') as project_types,
            exists (select 1 from maintenance_consents mc join projects p on p.id = mc.project_id where p.client_id = ${actor.clientId}) as has_maint`;
        const owned = new Set<string>();
        for (const pt of meta?.project_types ?? [o.project.project_type]) {
          if (pt === "website" || pt === "web_app") owned.add("business-website");
          if (pt === "ecommerce") owned.add("ecommerce");
          if (pt === "mobile_app") owned.add("mobile-app");
          if (pt === "maintenance") owned.add("website-maintenance");
        }
        if (meta?.has_maint) owned.add("website-maintenance");
        rec = recommend(services, { category: o.client.business_category, owned: [...owned], requested: meta?.open_ids ?? [] }, 1)[0] ?? null;
      } catch { /* optional marketplace tables */ }
    }

    return { o, askFeedback, activity, billing, rec };
  });
  return { ...bundle, pd };
}
