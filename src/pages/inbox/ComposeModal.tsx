// Motion Inbox: new email, reply and forward, with autosaved drafts.
import { useEffect, useRef, useState, type FormEvent } from "react";
import Modal from "../../components/Modal";
import { Loading } from "../../components/common";
import { useToast } from "../../components/Toast";
import {
  useCompanySettings,
  useUpdateInboxMessage,
  useUploadMailAsset,
  useMailTemplates,
  useSaveMailTemplate,
} from "../../lib/hooks";
import {
  createInboxScheduled,
  deleteInboxDraft,
  deleteInboxDraftRow,
  setInboxFollowup,
  downloadInboxRaw,
  insertInboxMessage,
  pushInbox,
  removeInboxDraftFiles,
  saveInboxDraft,
  uploadInboxDraftFile,
} from "../../lib/db";
import RecipientInput, { type BookEntry } from "../crm/RecipientInput";
import RichTextEditor from "../../components/RichTextEditor";
import { sendMail } from "../../lib/mail";
import { htmlToText, resolveMergeFields, type MergeContext } from "../../lib/mailMerge";
import { linkifyHtml } from "../../lib/mailStyle";
import { formatDateTime } from "../../lib/format";
import ExpacCcPicks from "../../components/ExpacCcPicks";
import { isSendShortcut, SEND_SHORTCUT_HINT } from "../../lib/shortcuts";
import type {
  InboxDraft,
  InboxDraftFile,
  InboxMessage,
  Job,
  Mailbox,
} from "../../lib/types";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type Parsed, parseRaw, shortDate } from "./shared";
import { blobUrlBase64, daysFromNow } from "./shared";
import { FollowUpSelect, SendLater } from "./FollowUps";

/** A picked file -> base64 (no data: prefix). */
function fileBase64(f: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(r.error);
    r.readAsDataURL(f);
  });
}
// /api/send-mail caps attachments at 15 MB together.
const ATTACH_LIMIT = 14 * 1024 * 1024;
const kb = (n: number) => `${Math.max(1, Math.round(n / 1024))} KB`;
const escHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** An email's html, ready to sit under a reply / forward: only its <body>,
 *  no scripts or <head> styles (they'd restyle the whole email). A reply
 *  also drops cid: images, their parts only go along with a forward. */
function quotableHtml(raw: string, keepCid: boolean): string {
  const body = raw.match(/<body\b[^>]*>([\s\S]*)<\/body>/i)?.[1] ?? raw;
  const out = body.replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<head\b[\s\S]*?<\/head>/gi, "");
  return keepCid ? out : out.replace(/<img\b[^>]*\bsrc=("|')cid:[^"']*\1[^>]*>/gi, "");
}

/** The original message under a reply or forward, Outlook style: a rule,
 *  its From / Sent / To / Cc / Subject, then the message itself. */
function originalBlock(msg: InboxMessage, parsed: Parsed | undefined, forward: boolean): string {
  const raw = parsed?.rawHtml ?? msg.body_html;
  const content = raw
    ? quotableHtml(raw, forward)
    : escHtml(parsed?.text ?? msg.body_text ?? msg.snippet ?? "").replace(/\n/g, "<br>");
  const from = msg.from_name ? `${escHtml(msg.from_name)} &lt;${escHtml(msg.from_email ?? "")}&gt;` : escHtml(msg.from_email ?? "");
  return (
    `<br><div style="border-top:1px solid #e1e1e1;padding-top:8px;margin-top:8px">` +
    (forward ? `---------- Forwarded message ----------<br>` : "") +
    `<b>From:</b> ${from}<br><b>Sent:</b> ${formatDateTime(msg.sent_at)}<br>` +
    `<b>To:</b> ${escHtml(msg.to_emails.join(", "))}<br>` +
    (msg.cc_emails.length ? `<b>Cc:</b> ${escHtml(msg.cc_emails.join(", "))}<br>` : "") +
    `<b>Subject:</b> ${escHtml(msg.subject ?? "")}</div><br>${content}`
  );
}

export interface ComposeState {
  replyTo?: InboxMessage;
  /** Reply all: everyone on the original stays on the reply (Cc). */
  replyAll?: boolean;
  /** The parsed original (reply / forward), for quoting it in full. */
  parsed?: Parsed;
  forward?: InboxMessage;
  /** Reopening a saved draft (0180). */
  draft?: InboxDraft;
  /** A reply Motion AI wrote (HTML), put above the signature to edit. */
  aiDraft?: string;
}

/** Saves a draft this long after the last change. */
const DRAFT_DELAY = 1500;

export function ComposeModal({
  replyTo,
  replyAll,
  parsed: parsedProp,
  forward: fwd,
  draft,
  aiDraft,
  draftsOn,
  book,
  jobs,
  onClose,
  inline,
  closeRef,
}: ComposeState & {
  /** Drafts table present (0180 run); otherwise nothing is autosaved. */
  draftsOn: boolean;
  book: BookEntry[];
  jobs: Job[];
  onClose: () => void;
  /** In the reading pane under the email (a reply), not a popup. */
  inline?: boolean;
  /** Lets the Inbox close it (saving the draft) before opening another email. */
  closeRef?: { current: (() => Promise<boolean>) | null };
}) {
  const original = replyTo ?? fwd;
  // A reopened draft loads its original's .eml here (the reading pane does it otherwise).
  const parsedQ = useQuery({
    queryKey: ["inbox_raw", original?.raw_path],
    queryFn: () => parseRaw(original?.raw_path as string),
    enabled: !parsedProp && !!original?.raw_path,
    staleTime: Infinity,
  });
  const parsed = parsedProp ?? parsedQ.data;
  const fwdFiles = fwd ? parsed?.attachments ?? [] : [];
  // Forwarded attachments still ticked, by name (null = all of them).
  const [keepNames, setKeepNames] = useState<string[] | null>(draft?.forward_files ?? null);
  const kept = (name: string) => keepNames === null || keepNames.includes(name);
  const [dragging, setDragging] = useState(false);
  const settingsQ = useCompanySettings();
  const settings = settingsQ.data;
  const templatesQ = useMailTemplates();
  const saveTemplate = useSaveMailTemplate();
  const uploadAsset = useUploadMailAsset();
  const update = useUpdateInboxMessage();
  const qc = useQueryClient();
  const { toast, error } = useToast();

  // Reply all: the sender in To, everyone else on the original in Cc
  // (never our own support@ / reply-to address).
  const [to, setTo] = useState(draft?.to_emails ?? replyTo?.from_email ?? "");
  const [cc, setCc] = useState(() => {
    if (draft) return draft.cc_emails;
    if (!replyTo || !replyAll) return "";
    const skip = new Set(
      ["support@expac.co.za", settings?.mail_reply_to ?? "", replyTo.from_email ?? ""].map((e) => e.toLowerCase()),
    );
    const seen = new Set<string>();
    return [...replyTo.to_emails, ...replyTo.cc_emails]
      .filter((e) => {
        const k = e.trim().toLowerCase();
        if (!k || skip.has(k) || seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .join(", ");
  });
  const [bcc, setBcc] = useState(draft?.bcc_emails ?? "");
  const [showBcc, setShowBcc] = useState(!!draft?.bcc_emails);
  const [subject, setSubject] = useState(
    draft
      ? draft.subject
      : replyTo
        ? /^re:/i.test(replyTo.subject ?? "")
          ? replyTo.subject ?? ""
          : `Re: ${replyTo.subject ?? ""}`
        : fwd
          ? /^(fw|fwd):/i.test(fwd.subject ?? "")
            ? fwd.subject ?? ""
            : `Fwd: ${fwd.subject ?? ""}`
          : "",
  );
  const [includeOriginal, setIncludeOriginal] = useState(draft?.include_original ?? true);

  // The signature sits in the body (edit or delete it before sending), with
  // two blank lines above it to type in, like Outlook. A draft keeps its own.
  const sig = settings?.mail_signature_html?.trim() || "";
  const blank = "<div><br></div><div><br></div>";
  const [body, setBody] = useState(draft?.body_html ?? "");
  const [seed, setSeed] = useState<string | null>(draft ? draft.body_html : null);
  useEffect(() => {
    // Settings failing to load just means no signature, never a stuck editor.
    if (seed !== null || settingsQ.isLoading) return;
    const top = aiDraft ? `${aiDraft}<div><br></div>` : blank;
    const s = sig ? `${top}${sig}` : top;
    setSeed(s);
    setBody((b) => (b.trim() ? b : s));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settingsQ.isLoading]);
  const [sending, setSending] = useState(false);
  // 0297: "remind me if no reply in N days" (with the send, or the scheduled send).
  const [followDays, setFollowDays] = useState<number | null>(null);

  // Attachments: files saved with the draft (storage) and ones picked since
  // (uploaded on the next save). Refs are the truth so overlapping saves
  // never upload a file twice; `bump` re-renders.
  const savedFiles = useRef<InboxDraftFile[]>(draft?.attachments ?? []);
  const newFiles = useRef<File[]>([]);
  const [, setBump] = useState(0);
  const bump = () => setBump((n) => n + 1);

  const typed = htmlToText(body).replace(htmlToText(sig), "").trim() !== "";
  const hasFiles = savedFiles.current.length + newFiles.current.length > 0;
  // Worth keeping as a draft: something written, attached or addressed.
  const worthSaving = typed || hasFiles || (!original && (!!to.trim() || !!subject.trim()));

  /* ---------- Drafts (0180) ---------- */
  const draftId = useRef<string | null>(draft?.id ?? null);
  const chain = useRef<Promise<void>>(Promise.resolve());
  const latest = useRef({ to, cc, bcc, subject, body, includeOriginal, keepNames });
  latest.current = { to, cc, bcc, subject, body, includeOriginal, keepNames };
  const [savedAt, setSavedAt] = useState<string | null>(draft ? draft.updated_at : null);
  const [saveError, setSaveError] = useState(false);
  // Set once sent or discarded: no more saves.
  const stopped = useRef(false);
  const lastSaveOk = useRef(true);

  /** Queue a save (one at a time, so a new draft is only inserted once). */
  function saveDraft(): Promise<void> {
    chain.current = chain.current.then(async () => {
      if (stopped.current) return;
      const v = latest.current;
      const row = {
        to_emails: v.to,
        cc_emails: v.cc,
        bcc_emails: v.bcc,
        subject: v.subject,
        body_html: v.body,
        reply_to_id: replyTo?.id ?? null,
        reply_all: !!replyAll,
        forward_id: fwd?.id ?? null,
        include_original: v.includeOriginal,
        forward_files: v.keepNames,
      };
      try {
        let saved = await saveInboxDraft(draftId.current, { ...row, attachments: savedFiles.current });
        draftId.current = saved.id;
        const pending = [...newFiles.current];
        if (pending.length) {
          const up: InboxDraftFile[] = [];
          for (const f of pending) up.push(await uploadInboxDraftFile(saved.id, f));
          newFiles.current = newFiles.current.filter((f) => !pending.includes(f));
          savedFiles.current = [...savedFiles.current, ...up];
          saved = await saveInboxDraft(saved.id, { attachments: savedFiles.current });
          bump();
        }
        setSavedAt(saved.updated_at);
        setSaveError(false);
        lastSaveOk.current = true;
        qc.invalidateQueries({ queryKey: ["inbox_drafts"] });
      } catch {
        setSaveError(true);
        lastSaveOk.current = false;
      }
    });
    return chain.current;
  }

  // Autosave a moment after each change (not on open: nothing changed yet).
  const timer = useRef<number | undefined>(undefined);
  const snap = JSON.stringify([to, cc, bcc, subject, body, includeOriginal, keepNames, savedFiles.current.length, newFiles.current.length]);
  const lastSnap = useRef<string | null>(null);
  const pending = useRef(false);
  useEffect(() => {
    if (!draftsOn || sending || seed === null) return;
    if (lastSnap.current === null) {
      lastSnap.current = snap;
      return;
    }
    if (snap === lastSnap.current) return;
    if (!worthSaving && !draftId.current) return;
    lastSnap.current = snap;
    window.clearTimeout(timer.current);
    pending.current = true;
    timer.current = window.setTimeout(() => {
      pending.current = false;
      void saveDraft();
    }, DRAFT_DELAY);
    return () => window.clearTimeout(timer.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snap, seed, draftsOn]);

  /** Closes it, saving the draft first; false when the person chose to keep it open. */
  async function close(): Promise<boolean> {
    window.clearTimeout(timer.current);
    // Unsaved changes (a save waiting, or not yet scheduled) are saved first.
    const needsSave = pending.current || snap !== lastSnap.current || (!draftId.current && worthSaving);
    pending.current = false;
    if (draftsOn && (needsSave || draftId.current)) {
      if (needsSave) await saveDraft();
      else await chain.current;
      if (lastSaveOk.current) {
        stopped.current = true;
        toast("Saved to Drafts");
        onClose();
        return true;
      }
      // The save failed: say so before anything is lost.
      if (!window.confirm("The draft couldn't be saved. Close anyway and lose what you've written?")) return false;
      onClose();
      return true;
    }
    if ((typed || hasFiles) && !sending && !window.confirm("Discard this email? What you've written will be lost."))
      return false;
    onClose();
    return true;
  }
  useEffect(() => {
    if (!closeRef) return;
    closeRef.current = close;
    return () => {
      closeRef.current = null;
    };
  });
  async function discard() {
    if ((typed || hasFiles) && !window.confirm("Discard this email? The draft will be deleted.")) return;
    window.clearTimeout(timer.current);
    stopped.current = true;
    await chain.current;
    if (draftId.current) {
      try {
        await deleteInboxDraft({ id: draftId.current, attachments: savedFiles.current });
      } catch {
        /* best effort, it stays in Drafts */
      }
      qc.invalidateQueries({ queryKey: ["inbox_drafts"] });
    }
    onClose();
  }

  function addFiles(list: FileList | File[] | null) {
    if (!list?.length) return;
    // Copy now: the picker is reset right after, which empties its FileList.
    newFiles.current = [...newFiles.current, ...list];
    bump();
  }
  function removeNewFile(f: File) {
    newFiles.current = newFiles.current.filter((x) => x !== f);
    bump();
  }
  function removeSavedFile(a: InboxDraftFile) {
    savedFiles.current = savedFiles.current.filter((x) => x.path !== a.path);
    bump();
    void removeInboxDraftFiles([a.path]).catch(() => undefined);
  }

  /* ---------- Templates ---------- */
  const firstTo = to.split(/[,;\s]+/).find((x) => x.includes("@"))?.toLowerCase() ?? "";
  const person = book.find((b) => b.email === firstTo);
  const job = original?.job_id ? jobs.find((j) => j.id === original.job_id) : undefined;
  const mergeCtx: MergeContext = {
    name:
      person?.name ||
      (replyTo && firstTo === (replyTo.from_email ?? "").toLowerCase() ? replyTo.from_name ?? "" : ""),
    company: person?.org || original?.record_name || job?.client?.company || "",
    customerName: job?.client?.company || (original?.category === "customer" ? original.record_name ?? "" : ""),
    shipmentNumber: job?.reference ?? original?.job_reference ?? "",
    customerReference: job?.po_no ?? "",
    origin: job?.origin ?? "",
    destination: job?.destination ?? "",
    mode: job?.mode ?? "",
    awb: job?.awb_mbl ?? "",
    containerNo: job?.container_no ?? "",
    vesselName: job?.vessel_name ?? "",
    carrierName: job?.carrier_name ?? "",
    etd: job?.etd ?? "",
    eta: job?.eta ?? "",
  };
  const [loadingTpl, setLoadingTpl] = useState(false);
  async function applyTemplate(id: string) {
    const t = templatesQ.data?.find((x) => x.id === id);
    if (!t) return;
    const html = resolveMergeFields(t.body, mergeCtx);
    // Untouched: the template goes above the signature; otherwise on top.
    setBody((b) => (typed ? `${html}<div><br></div>${b}` : `${html}<div><br></div>${sig}`));
    if (!subject.trim() || (!original && !typed)) setSubject(resolveMergeFields(t.subject, mergeCtx));
    if (t.attachments?.length) {
      setLoadingTpl(true);
      try {
        const got = await Promise.all(
          t.attachments.map(async (a) => {
            const blob = await (await fetch(a.url)).blob();
            return new File([blob], a.name, { type: blob.type });
          }),
        );
        addFiles(got);
      } catch {
        error("The template's attachments couldn't be added, attach them by hand");
      } finally {
        setLoadingTpl(false);
      }
    }
  }
  async function saveAsTemplate() {
    const name = window.prompt("Template name (e.g. Rate request to agent)", subject.replace(/^(re|fwd?):\s*/i, ""));
    if (!name?.trim()) return;
    // Without the signature: it's added to every email anyway.
    const withoutSig = sig ? body.replace(sig, "") : body;
    try {
      await saveTemplate.mutateAsync({
        patch: { name: name.trim(), subject: subject.replace(/^(re|fwd?):\s*/i, ""), body: withoutSig, attachments: [] },
      });
      toast(`Saved as template "${name.trim()}"`);
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not save the template");
    }
  }

  const list = (s: string) =>
    s
      .split(/[,;\s]+/)
      .map((x) => x.trim())
      .filter((x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x));

  function submit(e: FormEvent) {
    e.preventDefault();
    void deliver(null);
  }
  /** Send now, or (0297) queue it for `at`. */
  async function deliver(at: Date | null) {
    const toList = list(to);
    if (!toList.length) {
      error("Enter at least one recipient");
      return;
    }
    if (!typed && !fwd && !hasFiles) {
      error("Write a message");
      return;
    }
    const picked = fwdFiles.filter((a) => kept(a.name));
    const total =
      picked.reduce((n, a) => n + a.size, 0) +
      savedFiles.current.reduce((n, a) => n + a.size, 0) +
      newFiles.current.reduce((n, f) => n + f.size, 0);
    if (total > ATTACH_LIMIT) {
      error("The attachments are too large together (max about 14 MB), remove some");
      return;
    }
    window.clearTimeout(timer.current);
    setSending(true);
    const html = `${linkifyHtml(body)}${original && (includeOriginal || fwd) ? originalBlock(original, parsed, !!fwd) : ""}`;
    const text = htmlToText(body);
    const references = replyTo
      ? [replyTo.refs ?? "", replyTo.message_id ?? ""].join(" ").trim()
      : undefined;
    const ccList = list(cc);
    try {
      await chain.current;
      if (at) {
        // Scheduled (0297): the files go to storage, the Outbox job sends it then.
        const mbox = qc.getQueryData<Mailbox | null>(["my_mailbox"]) ?? null;
        const schedId = crypto.randomUUID();
        const files: InboxDraftFile[] = [...savedFiles.current];
        for (const a of picked) files.push(await uploadInboxDraftFile(schedId, new File([await (await fetch(a.url)).blob()], a.name)));
        for (const nf of newFiles.current) files.push(await uploadInboxDraftFile(schedId, nf));
        await createInboxScheduled({
          id: schedId,
          mailbox_id: mbox?.id ?? null,
          send_at: at.toISOString(),
          to_emails: toList,
          cc_emails: ccList,
          bcc_emails: list(bcc),
          subject: subject || "(no subject)",
          body_html: html,
          body_text: text,
          draft_html: body,
          from_name: settings?.mail_sender_name || null,
          reply_to: settings?.mail_reply_to || null,
          in_reply_to: replyTo?.message_id ?? null,
          refs: references ?? null,
          reply_to_id: replyTo?.id ?? null,
          forward_id: fwd?.id ?? null,
          thread_key: original?.thread_key ?? null,
          job_id: original?.job_id ?? null,
          job_linked_by: original?.job_id ? original?.job_linked_by ?? null : null,
          attachments: files,
          followup_days: followDays,
        });
        stopped.current = true;
        // The draft goes; its files now belong to the scheduled email.
        if (draftId.current) {
          await deleteInboxDraftRow(draftId.current).catch(() => undefined);
          qc.invalidateQueries({ queryKey: ["inbox_drafts"] });
        }
        qc.invalidateQueries({ queryKey: ["inbox_scheduled"] });
        toast(`Scheduled for ${formatDateTime(at.toISOString())}`);
        onClose();
        return;
      }
      const attachments = [
        ...(await Promise.all(picked.map(async (a) => ({ filename: a.name, content: await blobUrlBase64(a.url) })))),
        ...(await Promise.all(
          savedFiles.current.map(async (a) => ({
            filename: a.name,
            content: await fileBase64(new File([await downloadInboxRaw(a.path)], a.name)),
          })),
        )),
        ...(await Promise.all(newFiles.current.map(async (f) => ({ filename: f.name, content: await fileBase64(f) })))),
      ];
      // Your own mailbox (0227): sent from its address, a copy for its Sent folder when two-way.
      const mb = qc.getQueryData<Mailbox | null>(["my_mailbox"]) ?? null;
      const rowId = crypto.randomUUID();
      const sentRes = await sendMail({
        fromMailbox: !!mb,
        copyToSent: mb?.write_back ? rowId : undefined,
        to: toList,
        cc: ccList,
        bcc: list(bcc),
        subject: subject || "(no subject)",
        html,
        text,
        fromName: settings?.mail_sender_name || undefined,
        replyTo: settings?.mail_reply_to || undefined,
        inReplyTo: replyTo?.message_id ?? undefined,
        references,
        attachments: attachments.length ? attachments : undefined,
      });
      stopped.current = true;
      // Keep the sent message in the conversation (and on its shipment).
      await insertInboxMessage({
        ...(mb ? { id: rowId, mailbox_id: mb.id } : {}),
        ...(sentRes.copy
          ? {
              raw_path: sentRes.copy.rawPath,
              message_id: sentRes.copy.messageId,
              pending_append: true,
              pending_at: new Date().toISOString(),
            }
          : {}),
        direction: "out",
        mailbox: mb ? mb.email.split("@")[0] : "support",
        provider_id: sentRes.id,
        delivery_status: "sent",
        from_email: sentRes.mailbox?.email ?? mb?.email ?? "support@expac.co.za",
        from_name: settings?.mail_sender_name || "ExPac",
        to_emails: toList,
        cc_emails: ccList,
        subject: subject || "(no subject)",
        snippet: text.replace(/\s+/g, " ").trim().slice(0, 180),
        body_text: text,
        body_html: html,
        in_reply_to: replyTo?.message_id ?? null,
        refs: references ?? null,
        // A forward stays with the original's conversation and shipment.
        thread_key: original?.thread_key ?? null,
        job_id: original?.job_id ?? null,
        job_linked_by: original?.job_id ? original?.job_linked_by ?? null : null,
        has_attachments: attachments.length > 0,
        sent_at: new Date().toISOString(),
        seen: true,
        answered: false,
      });
      if (sentRes.copy) void pushInbox();
      if (followDays && mb) {
        await setInboxFollowup(rowId, daysFromNow(followDays).toISOString()).catch(() =>
          error("Sent, but the follow-up reminder couldn't be set"),
        );
        qc.invalidateQueries({ queryKey: ["inbox_followups"] });
      }
      if (replyTo) await update.mutateAsync({ id: replyTo.id, patch: { replied_at: new Date().toISOString() } });
      // Sent: the draft (and its files) go.
      await chain.current;
      if (draftId.current) {
        await deleteInboxDraft({ id: draftId.current, attachments: savedFiles.current }).catch(() => undefined);
        qc.invalidateQueries({ queryKey: ["inbox_drafts"] });
      }
      qc.invalidateQueries({ queryKey: ["inbox"] });
      qc.invalidateQueries({ queryKey: ["inbox_sent"] });
      toast(replyTo ? "Reply sent" : fwd ? "Email forwarded" : "Email sent");
      onClose();
    } catch (err) {
      stopped.current = false;
      error(err instanceof Error ? err.message : "Could not send");
    } finally {
      setSending(false);
    }
  }

  const templates = templatesQ.data ?? [];
  const title = replyTo ? (replyAll ? "Reply all" : "Reply") : fwd ? "Forward" : "New email";
  const form = (
    <form
      onSubmit={submit}
      onKeyDown={(e) => {
        if (!isSendShortcut(e)) return;
        e.preventDefault();
        if (!(sending || seed === null || loadingTpl)) e.currentTarget.requestSubmit();
      }}
      className={`inbox-compose${dragging ? " dragging" : ""}`}
      onDragOver={(e) => {
        if (![...e.dataTransfer.types].includes("Files")) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setDragging(false);
        addFiles(e.dataTransfer.files);
      }}
    >
      <div className="field">
        <label>
          To
          {!showBcc && (
            <button type="button" className="link-btn inbox-bcc-toggle" onClick={() => setShowBcc(true)}>
              Bcc
            </button>
          )}
        </label>
        <RecipientInput
          value={to}
          onChange={setTo}
          book={book}
          placeholder="Start typing a name or email"
          autoFocus={!replyTo && !draft}
        />
      </div>
      <div className={showBcc ? "grid2" : undefined}>
        <div className="field">
          <label>Cc</label>
          <RecipientInput value={cc} onChange={setCc} book={book} />
          <ExpacCcPicks value={cc} onChange={setCc} />
        </div>
        {showBcc && (
          <div className="field">
            <label>Bcc</label>
            <RecipientInput value={bcc} onChange={setBcc} book={book} />
          </div>
        )}
      </div>
      {/* Above the subject: no scrolling past a long reply to send it. */}
      <div className="inbox-compose-actions">
        {draftsOn && (
          <button type="button" className="btn outline warn" onClick={() => void discard()} style={{ marginRight: "auto" }}>
            Discard
          </button>
        )}
        <span className="hint send-hint">{SEND_SHORTCUT_HINT}</span>
        <button type="button" className="btn outline" onClick={() => void close()}>
          {draftsOn ? "Save draft & close" : "Cancel"}
        </button>
        <SendLater disabled={sending || seed === null || loadingTpl} onPick={(at) => void deliver(at)} />
        <button
          type="submit"
          className="btn"
          disabled={sending || seed === null || loadingTpl}
          title={SEND_SHORTCUT_HINT}
        >
          {sending ? "Sending…" : "Send"}
        </button>
      </div>
      <div className="field">
        <label>Subject</label>
        <input value={subject} onChange={(e) => setSubject(e.target.value)} />
      </div>
      <div className="inbox-compose-tools">
        <select
          value=""
          onChange={(e) => void applyTemplate(e.target.value)}
          disabled={!templates.length || loadingTpl}
          title={templates.length ? "Insert a saved template, filled in for this email" : "No templates yet"}
        >
          <option value="">{loadingTpl ? "Adding the template's files…" : templates.length ? "Insert template…" : "No templates yet"}</option>
          {templates.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="btn ghost small"
          onClick={() => void saveAsTemplate()}
          disabled={!typed || saveTemplate.isPending}
          title="Save this message as a template for next time"
        >
          Save as template
        </button>
        <FollowUpSelect value={followDays} onChange={setFollowDays} />
        <span className="inbox-draft-state">
          {!draftsOn
            ? ""
            : saveError
              ? "Draft not saved, check your connection"
              : savedAt
                ? `Draft saved ${shortDate(savedAt)}`
                : ""}
        </span>
      </div>
      <div className="field">
        {seed === null ? (
          <Loading />
        ) : (
          <RichTextEditor
            mail
            autoFocus={!!replyTo && !draft}
            value={body}
            onChange={setBody}
            onUploadImage={(f) => uploadAsset.mutateAsync(f)}
            trailing={
              <label className="inbox-attach-btn" title="Attach files (or drop them on this window)">
                📎 Attach
                <input
                  type="file"
                  multiple
                  hidden
                  onChange={(e) => {
                    addFiles(e.target.files);
                    e.target.value = "";
                  }}
                />
              </label>
            }
          />
        )}
        <span className="hint">
          Sent from support@expac.co.za
          {replyTo ? ", threaded under the original message" : ""}. Paste a screenshot straight into the message, or drop
          files anywhere on this window to attach them.{draftsOn ? " Saved to Drafts as you write." : ""}
        </span>
      </div>
      {(hasFiles || fwdFiles.length > 0) && (
        <div className="field">
          <label>Attachments</label>
          <div className="inbox-attachments" style={{ marginTop: 0 }}>
            {fwdFiles.map((a) => (
              <label key={a.url} className="inbox-attachment" style={{ cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={kept(a.name)}
                  onChange={() =>
                    setKeepNames((k) => {
                      const now = k ?? fwdFiles.map((x) => x.name);
                      return now.includes(a.name) ? now.filter((n) => n !== a.name) : [...now, a.name];
                    })
                  }
                />{" "}
                {a.name}
                <span className="muted"> {kb(a.size)}</span>
              </label>
            ))}
            {savedFiles.current.map((a) => (
              <span key={a.path} className="inbox-attachment">
                📎 {a.name}
                <span className="muted"> {kb(a.size)}</span>
                <button
                  type="button"
                  className="inbox-attachment-x"
                  title="Remove"
                  aria-label={`Remove ${a.name}`}
                  onClick={() => removeSavedFile(a)}
                >
                  ✕
                </button>
              </span>
            ))}
            {newFiles.current.map((f, i) => (
              <span key={`${f.name}-${i}`} className="inbox-attachment">
                📎 {f.name}
                <span className="muted"> {kb(f.size)}</span>
                <button
                  type="button"
                  className="inbox-attachment-x"
                  title="Remove"
                  aria-label={`Remove ${f.name}`}
                  onClick={() => removeNewFile(f)}
                >
                  ✕
                </button>
              </span>
            ))}
          </div>
        </div>
      )}
      {original && (
        <div className="field">
          {replyTo && (
            <label className="inbox-include-original">
              <input type="checkbox" checked={includeOriginal} onChange={(e) => setIncludeOriginal(e.target.checked)} />{" "}
              Include the original message below my reply
            </label>
          )}
          {(includeOriginal || fwd) && (
            <details className="inbox-original">
              <summary>
                {fwd ? "Forwarded message" : "Original message"} from {original.from_name || original.from_email},{" "}
                {formatDateTime(original.sent_at)}
              </summary>
              <iframe
                title="Original message"
                className="inbox-frame inbox-original-frame"
                sandbox=""
                srcDoc={`<style>body{font-family:Aptos,Calibri,"Segoe UI",sans-serif;font-size:13px;color:#2e2e2e;margin:10px;word-wrap:break-word}img{max-width:100%;height:auto}</style>${originalBlock(original, parsed, false)}`}
              />
            </details>
          )}
        </div>
      )}
    </form>
  );
  if (inline) {
    return (
      <section className="inbox-inline-compose" aria-label={title}>
        <div className="inbox-inline-head">
          <strong>{title}</strong>
          <button type="button" className="btn ghost small" onClick={() => void close()}>
            Close
          </button>
        </div>
        {form}
      </section>
    );
  }
  return (
    <Modal title={title} onClose={() => void close()} wide>
      {form}
    </Modal>
  );
}
