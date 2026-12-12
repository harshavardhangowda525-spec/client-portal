"use client";

import { ActionForm, Modal, Submit } from "@/components/forms";
import { decideRewardAction } from "@/app/actions/growth";

export function RewardDecision({ id, status }: { id: string; status: string }) {
  return (
    <Modal title="Decide on this reward" triggerClass="btn btn-sm btn-primary" trigger={status === "eligible" ? "Review" : "Mark issued"}>
      {(close) => (
        <ActionForm action={decideRewardAction.bind(null, id)} className="stack" toast onDone={(r) => { if (r?.ok) close(); }}>
          <label className="field"><span className="label">Note (required when not approving; for “issued”, how it was given)</span><textarea name="note" className="textarea" maxLength={1000} /></label>
          <div className="form-actions">
            {status === "eligible" && <Submit name="decision" value="rejected" className="btn btn-danger">Don&apos;t approve</Submit>}
            {status === "eligible" && <Submit name="decision" value="approved" className="btn btn-success">Approve</Submit>}
            {status === "approved" && <Submit name="decision" value="rejected" className="btn btn-danger">Cancel reward</Submit>}
            {status === "approved" && <Submit name="decision" value="issued">Mark issued</Submit>}
          </div>
        </ActionForm>
      )}
    </Modal>
  );
}
