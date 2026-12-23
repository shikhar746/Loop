"use client";

import { useState } from "react";
import { MailCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { resendVerification } from "@/lib/api-client";
import { toastError } from "@/lib/notify";

/** "Send a new link" for someone who still has to confirm their email. */
export function ResendVerification({ email }: { email: string }) {
  const [busy, setBusy] = useState(false);

  async function send() {
    setBusy(true);
    try {
      await resendVerification(email);
      toast.success("If this address is waiting to be confirmed, a new link is on its way.");
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button type="button" variant="outline" className="w-full" loading={busy} onClick={() => void send()}>
      {!busy && <MailCheck aria-hidden="true" />}
      Send a new link
    </Button>
  );
}
