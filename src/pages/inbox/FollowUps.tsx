// Motion Inbox follow-ups and scheduled send (0297): "remind me if no reply",
// the reader's follow-up strip, Compose's "Send later", and the Scheduled
// folder.
import { useState } from "react";
import DateInput from "../../components/DateInput";
import { EmptyState, ErrorNote, Loading } from "../../components/common";
import { useToast } from "../../components/Toast";
import { formatDateTime } from "../../lib/format";
import { useCancelInboxScheduled, useDeleteInboxScheduled, useDoneInboxFollowup, useInboxScheduled, useSetInboxFollowup } from "../../lib/hooks";
import type { InboxFollowup, InboxMessage, InboxScheduled } from "../../lib/types";
import { daysFromNow, snoozeChoices } from "./shared";

const TIMES = Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`);

/** Quick choices plus "a date and time" (dd/mm/yyyy, never a native picker). */
function WhenPicker({
  choices,
  action,
  onPick,
  onCancel,
}: {
  choices: { label: string; at: Date }[];
  action: string;
  onPick: (at: Date) => void;
  onCancel: () => void;
}) {
  const [custom, setCustom] = useState(false);
  const [day, setDay] = useState("");
  const [time, setTime] = useState("08:00");
  const at = day ? new Date(`${day}T${time}:00`) : null;
  const ok = !!at && !isNaN(at.getTime()) && at.getTime() > Date.now();
  return (
    <div className="inbox-when">
      {!custom ? (
        <>
          {choices.map((c) => (
            <button key={c.label} type="button" onClick={() => onPick(c.at)}>
              {c.label}
            </button>
          ))}
          <button type="button" onClick={() => setCustom(true)}>
            Pick a date and time…
          </button>
          <button type="button" className="muted" onClick={onCancel}>
            Cancel
          </button>
        </>
      ) : (
        <div className="inbox-when-custom">
          <DateInput value={day} onChange={setDay} title="Date" />
          <select value={time} onChange={(e) => setTime(e.target.value)} aria-label="Time">
            {TIMES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
          <button type="button" className="btn small" disabled={!ok} onClick={() => at && ok && onPick(at)}>
            {action}
          </button>
          <button type="button" className="btn ghost small" onClick={() => setCustom(false)} aria-label="Back">
            ✕
          </button>
        </div>
      )}
    </div>
  );
}

/* ---------- Compose ---------- */

/** "Send later ▾" beside Send. */
export function SendLater({ disabled, onPick }: { disabled: boolean; onPick: (at: Date) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="inbox-later">
      <button type="button" className="btn outline" disabled={disabled} onClick={() => setOpen((v) => !v)} title="Send it at a date and time you choose">
        Send later ▾
      </button>
      {open && (
        <WhenPicker
          choices={snoozeChoices()}
          action="Schedule"
          onPick={(at) => {
            setOpen(false);
            onPick(at);
          }}
          onCancel={() => setOpen(false)}
        />
      )}
    </span>
  );
}

const FOLLOW_DAYS = [1, 2, 3, 5, 7, 14];

/** "Remind me if no reply in …" on Compose. */
export function FollowUpSelect({ value, onChange }: { value: number | null; onChange: (days: number | null) => void }) {
  return (
    <select
      className="inbox-follow-select"
      value={value ?? ""}
      onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}
      title="Motion reminds you (notification) if nobody has replied by then"
    >
      <option value="">No follow-up reminder</option>
      {FOLLOW_DAYS.map((d) => (
        <option key={d} value={d}>
          Remind me if no reply in {d === 7 ? "1 week" : d === 14 ? "2 weeks" : `${d} day${d === 1 ? "" : "s"}`}
        </option>
      ))}
    </select>
  );
}

/* ---------- Reader ---------- */

/** Your follow-up on this conversation, with Done / Clear. */
export function FollowUpBar({ msg, followup }: { msg: InboxMessage; followup: InboxFollowup | undefined }) {
  const done = useDoneInboxFollowup();
  const set = useSetInboxFollowup();
  const { toast, error } = useToast();
  if (!followup) return null;
  const due = followup.status === "due" || Date.parse(followup.due_at) <= Date.now();
  return (
    <div className={`inbox-follow-bar${due ? " due" : ""}`}>
      <span>
        ⏰ <b>{due ? "Follow-up due" : "Follow up"}</b> {due ? "since" : "on"} {formatDateTime(followup.due_at)}
        {followup.if_no_reply ? (due ? ", nobody has replied" : ", if nobody replies") : ""}
      </span>
      <button
        type="button"
        className="btn ghost small"
        onClick={() => done.mutate(followup.id, { onSuccess: () => toast("Follow-up done"), onError: (e) => error(e instanceof Error ? e.message : "Could not save") })}
      >
        Done
      </button>
      <button
        type="button"
        className="link-btn"
        onClick={() =>
          set.mutate(
            { messageId: msg.id, due: null },
            { onSuccess: () => toast("Follow-up cleared"), onError: (e) => error(e instanceof Error ? e.message : "Could not save") },
          )
        }
      >
        Clear
      </button>
    </div>
  );
}

/** In the reader's More menu: set a follow-up on this conversation. */
export function FollowUpMenu({ msg, onDone }: { msg: InboxMessage; onDone: () => void }) {
  const set = useSetInboxFollowup();
  const { toast, error } = useToast();
  const [open, setOpen] = useState(false);
  const [ifNoReply, setIfNoReply] = useState(true);
  function pick(at: Date) {
    set.mutate(
      { messageId: msg.id, due: at.toISOString(), ifNoReply },
      {
        onSuccess: () => {
          toast(`Follow-up set for ${formatDateTime(at.toISOString())}`);
          onDone();
        },
        onError: (e) => error(e instanceof Error ? e.message : "Could not set the follow-up"),
      },
    );
  }
  if (!open)
    return (
      <button type="button" onClick={() => setOpen(true)} title="Motion reminds you on a date, or only if nobody replies">
        ⏰ Follow up…
      </button>
    );
  return (
    <div className="inbox-menu-row inbox-follow-menu">
      <label className="inbox-check-row">
        <input type="checkbox" checked={ifNoReply} onChange={(e) => setIfNoReply(e.target.checked)} /> Only if nobody replies
      </label>
      <WhenPicker
        choices={[
          { label: "Tomorrow (08:00)", at: daysFromNow(1) },
          { label: "In 2 days", at: daysFromNow(2) },
          { label: "In 3 days", at: daysFromNow(3) },
          { label: "In 1 week", at: daysFromNow(7) },
        ]}
        action="Set"
        onPick={pick}
        onCancel={() => setOpen(false)}
      />
    </div>
  );
}

/* ---------- Scheduled folder ---------- */

const SCHED_LABEL: Record<InboxScheduled["status"], string> = {
  scheduled: "Scheduled",
  sending: "Sending",
  sent: "Sent",
  failed: "Not sent",
  cancelled: "Cancelled",
};

/** Emails waiting to go (and ones that failed), with Cancel / back to Drafts. */
export function ScheduledList({ needle }: { needle: string }) {
  const q = useInboxScheduled();
  const cancel = useCancelInboxScheduled();
  const del = useDeleteInboxScheduled();
  const { toast, error } = useToast();
  if (q.isLoading) return <Loading />;
  if (q.isError) return <ErrorNote error={q.error} />;
  const rows = (q.data ?? []).filter(
    (s) => !needle || [s.subject, ...s.to_emails].some((v) => (v ?? "").toLowerCase().includes(needle)),
  );
  if (rows.length === 0) return <EmptyState>Nothing scheduled. Use "Send later" in an email to send it at a set time.</EmptyState>;
  return (
    <>
      {rows.map((s) => (
        <div key={s.id} className="inbox-row inbox-sched-row">
          <div className="inbox-row-gutter">
            <span className={`inbox-dot ${s.status === "failed" ? "view-needs" : "cat-draft"}`} />
          </div>
          <div className="inbox-row-main">
            <div className="inbox-row-top">
              <span className="inbox-from">To: {s.to_emails.join(", ")}</span>
              <span className="inbox-date">{formatDateTime(s.send_at)}</span>
            </div>
            <div className="inbox-subject">
              {s.attachments.length > 0 && <span title="Attachments">📎 </span>}
              {s.subject || "(no subject)"}
            </div>
            <div className="inbox-meta">
              <span className={`inbox-chip ${s.status === "failed" ? "needs" : "job"}`}>{SCHED_LABEL[s.status]}</span>
              {s.followup_days ? <span className="inbox-chip">Follow-up after {s.followup_days} d</span> : null}
              {s.error && <span className="inbox-snippet">{s.error}</span>}
            </div>
            {(s.status === "scheduled" || s.status === "failed") && (
              <div className="inbox-sched-actions">
                <button
                  type="button"
                  className="btn small outline"
                  disabled={cancel.isPending}
                  onClick={() =>
                    cancel.mutate(s, {
                      onSuccess: () => toast("Back in Drafts, not sent"),
                      onError: (e) => error(e instanceof Error ? e.message : "Could not cancel"),
                    })
                  }
                  title="Don't send it; keep it in Drafts to change or send yourself"
                >
                  {s.status === "failed" ? "Back to Drafts" : "Cancel, back to Drafts"}
                </button>
                {s.status === "failed" && (
                  <button
                    type="button"
                    className="btn small ghost warn"
                    onClick={() => {
                      if (!window.confirm("Delete this email? It hasn't been sent.")) return;
                      del.mutate(s, { onSuccess: () => toast("Deleted"), onError: (e) => error(e instanceof Error ? e.message : "Could not delete") });
                    }}
                  >
                    Delete
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      ))}
    </>
  );
}
