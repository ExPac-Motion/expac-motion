// Motion Inbox team work (0295): who owns a conversation, its status
// (Open / Waiting / Done) and internal notes with @mentions. Shown in the
// reader above the conversation. Members of a shared mailbox are listed in
// the Mailbox panel (admins choose them).

import { useState } from "react";
import { useToast } from "../../components/Toast";
import {
  useAddInboxNote,
  useDeleteInboxNote,
  useInboxNotes,
  useMailboxMembers,
  useSaveInboxThread,
  useSetMailboxMembers,
} from "../../lib/hooks";
import { formatDateTime } from "../../lib/format";
import type { InboxMessage, InboxThread, InboxThreadStatus, Mailbox, Profile } from "../../lib/types";
import { STATUS_LABEL, personName, threadKeyOf, useStaff } from "./shared";
import { useAuth } from "../../auth/AuthProvider";

const firstName = (p: Profile) => personName(p).split(/[\s@]/)[0];

/** Owner + status + notes for the open conversation. */
export function ThreadTeam({ msg, thread }: { msg: InboxMessage; thread: InboxThread | undefined }) {
  const { user } = useAuth();
  const me = user?.id ?? null;
  const staff = useStaff();
  const save = useSaveInboxThread();
  const { toast, error } = useToast();
  const mailboxId = msg.mailbox_id ?? null;
  const key = threadKeyOf(msg);
  const notesQ = useInboxNotes(mailboxId, key);
  const notes = notesQ.data ?? [];
  const [showNotes, setShowNotes] = useState(false);
  const status: InboxThreadStatus = thread?.status ?? "open";
  const owner = thread?.assigned_to ?? null;

  if (!mailboxId) return null;

  function set(patch: Partial<Pick<InboxThread, "assigned_to" | "status">>, done: string) {
    save.mutate(
      { mailbox_id: mailboxId as string, thread_key: key, subject: msg.subject, patch },
      { onSuccess: () => toast(done), onError: (e) => error(e instanceof Error ? e.message : "Could not save") },
    );
  }
  const ownerName = (id: string) => personName(staff.find((p) => p.id === id));

  return (
    <div className="inbox-team">
      <div className="inbox-team-bar">
        <label className="inbox-team-owner" title="Who is handling this conversation">
          <span className="muted">Owner</span>
          <select
            value={owner ?? ""}
            onChange={(e) => {
              const v = e.target.value || null;
              set({ assigned_to: v }, v ? (v === me ? "You own this conversation" : `Assigned to ${ownerName(v)}`) : "Unassigned");
            }}
          >
            <option value="">Unassigned</option>
            {staff.map((p) => (
              <option key={p.id} value={p.id}>
                {personName(p)}
                {p.id === me ? " (me)" : ""}
              </option>
            ))}
          </select>
        </label>
        {owner !== me && me && (
          <button type="button" className="btn ghost small" onClick={() => set({ assigned_to: me }, "You own this conversation")}>
            Take it
          </button>
        )}
        <div className="inbox-team-status" role="group" aria-label="Conversation status">
          {(["open", "waiting", "done"] as InboxThreadStatus[]).map((s) => (
            <button
              key={s}
              type="button"
              className={`inbox-status-btn s-${s}${status === s ? " on" : ""}`}
              aria-pressed={status === s}
              title={
                s === "open" ? "Needs work from ExPac" : s === "waiting" ? "Waiting on the customer or supplier; a new email from them reopens it" : "Handled; a new email from outside reopens it"
              }
              onClick={() => status !== s && set({ status: s }, `Marked ${STATUS_LABEL[s].toLowerCase()}`)}
            >
              {STATUS_LABEL[s]}
            </button>
          ))}
        </div>
        <button type="button" className={`btn ghost small inbox-team-notes-btn${showNotes ? " on" : ""}`} onClick={() => setShowNotes((v) => !v)}>
          Notes{notes.length ? ` (${notes.length})` : ""}
        </button>
      </div>
      {thread?.assigned_at && owner && (
        <div className="inbox-team-meta muted">
          {owner === me ? "Yours" : ownerName(owner)} since {formatDateTime(thread.assigned_at)}
        </div>
      )}
      {(showNotes || notes.length > 0) && (
        <ThreadNotes
          mailboxId={mailboxId}
          threadKey={key}
          subject={msg.subject}
          staff={staff}
          me={me}
          open={showNotes}
          onOpen={() => setShowNotes(true)}
        />
      )}
    </div>
  );
}

function ThreadNotes({
  mailboxId,
  threadKey,
  subject,
  staff,
  me,
  open,
  onOpen,
}: {
  mailboxId: string;
  threadKey: string;
  subject: string | null;
  staff: Profile[];
  me: string | null;
  open: boolean;
  onOpen: () => void;
}) {
  const notesQ = useInboxNotes(mailboxId, threadKey);
  const notes = notesQ.data ?? [];
  const add = useAddInboxNote();
  const del = useDeleteInboxNote();
  const { toast, error } = useToast();
  const [body, setBody] = useState("");

  // @First name (or @full name) of a colleague mentions them.
  const mentioned = (text: string) =>
    staff
      .filter((p) => p.id !== me)
      .filter((p) => {
        const t = text.toLowerCase();
        return t.includes(`@${personName(p).toLowerCase()}`) || new RegExp(`@${firstName(p)}\\b`, "i").test(text);
      })
      .map((p) => p.id);

  function submit() {
    const text = body.trim();
    if (!text) return;
    add.mutate(
      { mailbox_id: mailboxId, thread_key: threadKey, body: text, mentions: mentioned(text), subject },
      {
        onSuccess: () => {
          setBody("");
          const n = mentioned(text).length;
          toast(n ? `Note added, ${n} colleague${n === 1 ? "" : "s"} told` : "Note added");
        },
        onError: (e) => error(e instanceof Error ? e.message : "Could not add the note"),
      },
    );
  }

  if (!open) {
    const last = notes[notes.length - 1];
    return last ? (
      <button type="button" className="inbox-note-peek" onClick={onOpen} title="Show the team notes">
        <strong>{personName(staff.find((p) => p.id === last.author_id))}:</strong> {last.body.slice(0, 140)}
        {notes.length > 1 ? <span className="muted"> · {notes.length} notes</span> : null}
      </button>
    ) : null;
  }

  return (
    <div className="inbox-notes">
      {notes.map((n) => (
        <div key={n.id} className="inbox-note">
          <div className="inbox-note-head">
            <strong>{personName(staff.find((p) => p.id === n.author_id))}</strong>
            <span className="muted">{formatDateTime(n.created_at)}</span>
            {n.author_id === me && (
              <button
                type="button"
                className="link-btn"
                onClick={() => del.mutate({ id: n.id, mailbox_id: mailboxId, thread_key: threadKey }, { onError: (e) => error(e instanceof Error ? e.message : "Could not delete") })}
              >
                Delete
              </button>
            )}
          </div>
          <div className="inbox-note-body">{n.body}</div>
        </div>
      ))}
      <div className="inbox-note-new">
        <textarea
          rows={2}
          value={body}
          placeholder="Internal note, only ExPac sees it. Type @ and a name to tell a colleague."
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
              e.preventDefault();
              submit();
            }
          }}
        />
        <div className="inbox-note-actions">
          {staff.filter((p) => p.id !== me).length > 0 && (
            <select
              value=""
              onChange={(e) => {
                const p = staff.find((x) => x.id === e.target.value);
                if (p) setBody((b) => `${b}${b && !b.endsWith(" ") ? " " : ""}@${firstName(p)} `);
              }}
              title="Mention a colleague"
            >
              <option value="">@ Mention…</option>
              {staff
                .filter((p) => p.id !== me)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {personName(p)}
                  </option>
                ))}
            </select>
          )}
          <button type="button" className="btn small" disabled={!body.trim() || add.isPending} onClick={submit}>
            Add note
          </button>
        </div>
      </div>
    </div>
  );
}

/** Mailbox panel: who shares this mailbox (admins choose). */
export function MailboxMembers({ mailbox, isAdmin }: { mailbox: Mailbox; isAdmin: boolean }) {
  const staff = useStaff();
  const membersQ = useMailboxMembers(mailbox.id);
  const setMembers = useSetMailboxMembers();
  const { toast, error } = useToast();
  const members = new Set(membersQ.data ?? []);
  const others = staff.filter((p) => p.id !== mailbox.owner_id);

  function toggle(id: string, on: boolean) {
    const next = new Set(members);
    if (on) next.add(id);
    else next.delete(id);
    setMembers.mutate(
      { mailboxId: mailbox.id, users: [...next] },
      { onSuccess: () => toast(on ? "Added to the mailbox" : "Removed from the mailbox"), onError: (e) => error(e instanceof Error ? e.message : "Could not save") },
    );
  }

  return (
    <>
      <h3>Shared with the team</h3>
      {others.length === 0 ? (
        <p className="hint">No other ExPac logins yet. Once colleagues have a login, tick them here to share this mailbox.</p>
      ) : isAdmin ? (
        <>
          <div className="inbox-members">
            {others.map((p) => (
              <label key={p.id} className="inbox-check-row">
                <input type="checkbox" checked={members.has(p.id)} disabled={setMembers.isPending} onChange={(e) => toggle(p.id, e.target.checked)} />
                {personName(p)}
                {p.department ? <span className="muted"> · {p.department}</span> : null}
              </label>
            ))}
          </div>
          <p className="hint">
            Members see and work this mailbox's mail in Motion Inbox: reply, assign, add notes. They also need the Motion
            Inbox permission. Its connection and two-way setting stay with the owner.
          </p>
        </>
      ) : (
        <p className="muted">
          {members.size
            ? `Shared with ${[...members].map((id) => personName(staff.find((p) => p.id === id))).join(", ")}.`
            : "Not shared with anyone yet."}{" "}
          An admin chooses who shares it.
        </p>
      )}
    </>
  );
}
