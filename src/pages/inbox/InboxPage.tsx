import { PageHeader } from "../../components/common";
import { useMyMailbox } from "../../lib/hooks";
import InboxTab from "./InboxTab";

/**
 * Motion Inbox: its own module at /inbox (was Sales CRM › Inbox), behind
 * the "inbox" permission (App.tsx). Sales CRM's old ?tab=inbox link
 * redirects here.
 */
export default function InboxPage() {
  const mailbox = useMyMailbox().data;
  return (
    <>
      <PageHeader eyebrow={mailbox?.email ?? "support@expac.co.za"} title="Motion Inbox" />
      <InboxTab />
    </>
  );
}
