-- Infinity Web & Apps — Portal & Proposal query performance indexes
-- Eliminates sequential scans on proposals by project, unread notifications/messages,
-- active proposals, invoice status lookups, and document attachment lookups.

create index if not exists proposals_project_idx
  on proposals (project_id)
  where project_id is not null;

create index if not exists proposal_versions_visible_latest_idx
  on proposal_versions (proposal_id, version_no desc)
  where status <> 'draft';

create index if not exists proposal_versions_client_open_idx
  on proposal_versions (client_id, valid_until)
  where status in ('sent', 'viewed', 'changes_requested');

create index if not exists invoices_project_status_due_idx
  on invoices (project_id, status, due_date);

create index if not exists previews_project_status_idx
  on previews (project_id, status, version_no desc);

create index if not exists comments_thread_idx
  on comments (project_id, created_at desc)
  where target_type = 'thread';

create index if not exists documents_preview_idx
  on documents (project_id, preview_id)
  where preview_id is not null;

create index if not exists documents_update_idx
  on documents (project_id, update_id)
  where update_id is not null;

create index if not exists notifications_unread_idx
  on notifications (user_id, created_at desc)
  where read_at is null;
