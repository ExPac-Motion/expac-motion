// Notes tab on a record (0285): add a note, mention colleagues (they're
// notified), pin it, or turn it into a task. Older Tasks & Notes notes
// linked to the record show underneath.
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ErrorNote, Loading } from "./common";
import { useToast } from "./Toast";
import { formatDateTime } from "../lib/format";
import { useMyProfile, useOpsTasks, useProfiles, useSaveOpsTask } from "../lib/hooks";
import {
  mentionedIn,
  taskLinkFor,
  useRecordNoteMutations,
  useRecordNotes,
  type NoteRecordKind,
  type RecordNote,
} from "../lib/recordNotes";
import type { OpsTask } from "../lib/types";

export default function NotesPanel({ kind, id }: { kind: NoteRecordKind; id: string }) {
  const { toast, error } = useToast();
  const me = useMyProfile().data;
  const isAdmin = me?.role === "admin";
  const staff = (useProfiles().data ?? []).filter((p) => p.role === "admin" || p.role === "user");
  const nameOf = (uid: string | null) => staff.find((p) => p.id === uid)?.full_name || "Someone";
  const notesQ = useRecordNotes(kind, id);
  const m = useRecordNoteMutations(kind, id);
  const saveTask = useSaveOpsTask();
  const tasksQ = useOpsTasks();

  const [body, setBody] = useState("");
  const [mentions, setMentions] = useState<string[]>([]);
  const [pinned, setPinned] = useState(false);
  const [editing, setEditing] = useState<{ id: string; body: string } | null>(null);

  const link = taskLinkFor(kind, id);
  const linkKey = Object.keys(link)[0] as keyof OpsTask | undefined;
  const olderNotes = useMemo(
    () => (linkKey ? (tasksQ.data ?? []).filter((t) => t.kind === "note" && t[linkKey] === id) : []),
    [tasksQ.data, linkKey, id],
  );

  const fail = (e: unknown) => error(e instanceof Error ? e.message : "Could not save");

  function submit() {
    const text = body.trim();
    if (!text || !me) return;
    const all = Array.from(new Set([...mentions, ...mentionedIn(text, staff)])).filter((u) => u !== me.id);
    m.add.mutate(
      { body: text, mentions: all, pinned, author_id: me.id },
      {
        onSuccess: () => {
          setBody("");
          setMentions([]);
          setPinned(false);
          toast(all.length ? `Note added, ${all.length} notified` : "Note added");
        },
        onError: fail,
      },
    );
  }

  async function toTask(n: RecordNote) {
    const first = n.body.split("\n")[0].trim();
    try {
      const task = await saveTask.mutateAsync({
        values: {
          kind: "task",
          title: first.length > 120 ? first.slice(0, 117) + "..." : first,
          body: n.body,
          ...link,
        },
      });
      await m.update.mutateAsync({ id: n.id, patch: { task_id: (task as OpsTask).id } });
      toast("Task created");
    } catch (e) {
      fail(e);
    }
  }

  function saveEdit(n: RecordNote) {
    if (!editing) return;
    const text = editing.body.trim();
    if (!text) return;
    const added = mentionedIn(text, staff).filter((u) => u !== me?.id && !n.mentions.includes(u));
    m.update.mutate(
      { id: n.id, patch: { body: text, mentions: [...n.mentions, ...added], edited_at: new Date().toISOString() } },
      { onSuccess: () => setEditing(null), onError: fail },
    );
  }

  if (notesQ.isLoading) return <Loading />;
  if (notesQ.data === null) return <ErrorNote error={new Error("Notes need migration 0285 in Supabase.")} />;
  if (notesQ.error) return <ErrorNote error={notesQ.error} />;

  const notes = [...(notesQ.data ?? [])].sort(
    (a, b) => Number(b.pinned) - Number(a.pinned) || b.created_at.localeCompare(a.created_at),
  );
  const free = staff.filter((p) => p.id !== me?.id && !mentions.includes(p.id));

  return (
    <div className="notes-panel">
      <div className="notes-compose">
        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder="Add a note… type @Name to mention a colleague"
          rows={3}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) submit();
          }}
        />
        <div className="notes-compose-bar">
          <select value="" onChange={(e) => e.target.value && setMentions((x) => [...x, e.target.value])} aria-label="Mention a colleague">
            <option value="">Mention someone…</option>
            {free.map((p) => (
              <option key={p.id} value={p.id}>
                {p.full_name || "Unnamed"}
              </option>
            ))}
          </select>
          {mentions.map((u) => (
            <span key={u} className="chip sm on">
              @{nameOf(u)}{" "}
              <button type="button" className="link-btn" onClick={() => setMentions((x) => x.filter((y) => y !== u))} aria-label="Remove">
                ×
              </button>
            </span>
          ))}
          <label className="check" style={{ marginLeft: "auto" }}>
            <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} /> Pin
          </label>
          <button type="button" className="btn" onClick={submit} disabled={!body.trim() || m.add.isPending}>
            Add note
          </button>
        </div>
      </div>

      {notes.length === 0 && olderNotes.length === 0 ? (
        <p className="muted">No notes yet.</p>
      ) : (
        <div className="notes-list">
          {notes.map((n) => {
            const mine = n.author_id === me?.id;
            return (
              <div key={n.id} className={`note-card${n.pinned ? " pinned" : ""}`}>
                <div className="note-head">
                  <b>{nameOf(n.author_id)}</b>
                  <span className="muted small">
                    {formatDateTime(n.created_at)}
                    {n.edited_at ? " (edited)" : ""}
                  </span>
                  {n.pinned && <span className="chip sm">Pinned</span>}
                  <span className="note-actions">
                    <button type="button" className="link-btn" onClick={() => m.update.mutate({ id: n.id, patch: { pinned: !n.pinned } }, { onError: fail })}>
                      {n.pinned ? "Unpin" : "Pin"}
                    </button>
                    {n.task_id ? (
                      <Link to="/ops?tab=tasks">Task created</Link>
                    ) : (
                      <button type="button" className="link-btn" onClick={() => toTask(n)} disabled={saveTask.isPending}>
                        Turn into task
                      </button>
                    )}
                    {mine && (
                      <button type="button" className="link-btn" onClick={() => setEditing({ id: n.id, body: n.body })}>
                        Edit
                      </button>
                    )}
                    {(mine || isAdmin) && (
                      <button
                        type="button"
                        className="link-btn"
                        onClick={() => {
                          if (window.confirm("Delete this note?")) m.remove.mutate(n.id, { onError: fail });
                        }}
                      >
                        Delete
                      </button>
                    )}
                  </span>
                </div>
                {editing?.id === n.id ? (
                  <div className="notes-compose">
                    <textarea value={editing.body} onChange={(e) => setEditing({ id: n.id, body: e.target.value })} rows={3} />
                    <div className="notes-compose-bar">
                      <button type="button" className="btn ghost" onClick={() => setEditing(null)}>
                        Cancel
                      </button>
                      <button type="button" className="btn" onClick={() => saveEdit(n)} disabled={m.update.isPending}>
                        Save
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="note-body">{n.body}</div>
                )}
                {n.mentions.length > 0 && (
                  <div className="muted small">Mentioned: {n.mentions.map((u) => "@" + nameOf(u)).join(", ")}</div>
                )}
              </div>
            );
          })}
          {olderNotes.length > 0 && (
            <>
              <div className="notes-older-head muted small">From Tasks &amp; Notes</div>
              {olderNotes.map((t) => (
                <div key={t.id} className="note-card older">
                  <div className="note-head">
                    <b>{t.title}</b>
                    <span className="muted small">{formatDateTime(t.created_at)}</span>
                  </div>
                  {t.body && <div className="note-body">{t.body}</div>}
                </div>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}
