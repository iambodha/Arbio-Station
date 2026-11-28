import { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import type { Role } from '@arbio-station/voice-contracts';

async function copyText(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    const textarea = document.createElement('textarea');
    textarea.value = value;
    textarea.setAttribute('readonly', 'true');
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.select();
    let copied = false;
    try {
      copied = document.execCommand('copy');
    } catch {
      copied = false;
    }
    textarea.remove();
    return copied;
  }
}

export function InviteLinks({ links }: { links: Record<Role, string> | null }) {
  const [copiedRole, setCopiedRole] = useState<Role | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  if (!links) {
    return (
      <section className="panel" aria-labelledby="invite-links-title">
        <h2 id="invite-links-title">Participant invites</h2>
        <p className="muted-text">
          New participant links are only available in the browser flow that created this session. Create a new session if fresh capability links are needed.
        </p>
      </section>
    );
  }

  const copyLink = async (role: Role): Promise<void> => {
    const success = await copyText(links[role]);
    setCopyFailed(!success);
    setCopiedRole(success ? role : null);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      setCopiedRole(null);
      setCopyFailed(false);
    }, 2_500);
  };

  return (
    <section className="panel" aria-labelledby="invite-links-title">
      <h2 id="invite-links-title">Participant invites</h2>
      <p className="muted-text">These links contain session capability tokens in the URL fragment. Copy them only into the intended test browser.</p>
      <div className="button-row">
        {(['guest', 'human'] as const).map((role) => (
          <button key={role} type="button" className="button secondary" onClick={() => void copyLink(role)}>
            {copiedRole === role ? <Check aria-hidden="true" size={16} /> : <Copy aria-hidden="true" size={16} />}
            {copiedRole === role ? `${role === 'guest' ? 'Guest' : 'Human'} link copied` : `Copy ${role === 'guest' ? 'guest' : 'human'} invite`}
          </button>
        ))}
      </div>
      <div aria-live="polite" className="inline-status">
        {copyFailed ? <span className="status-text warning">Copy failed. Use the browser clipboard permission and try again.</span> : null}
        {copiedRole ? <span className="status-text success">Copied. The visible address bar will not retain the token after opening.</span> : null}
      </div>
    </section>
  );
}
