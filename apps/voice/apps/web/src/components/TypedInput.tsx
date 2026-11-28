import { useState, type FormEvent } from 'react';
import { Send } from 'lucide-react';

export function TypedInput({
  disabled,
  demo,
  onSend
}: {
  disabled: boolean;
  demo: boolean;
  onSend: (text: string) => boolean;
}) {
  const [draft, setDraft] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const text = draft.trim();
    if (!text) return;
    const sent = onSend(text);
    if (sent) {
      setDraft('');
      setNotice(null);
    } else {
      setNotice('The typed message could not be sent while the session connection is unavailable.');
    }
  };

  return (
    <section className="typed-input-panel" aria-labelledby="typed-input-title">
      <div className="typed-input-heading">
        <h2 id="typed-input-title">Type instead of speaking</h2>
        {demo ? <span className="demo-badge">typed demo — not live Gemini audio</span> : null}
      </div>
      {demo ? (
        <p className="demo-explanation">
          Provider configuration is absent or incomplete, so this path may exercise only the application/demo flow. It must not be read as successful Gemini, Gradium or translation-provider operation.
        </p>
      ) : null}
      <form onSubmit={submit} className="typed-form">
        <label className="visually-hidden" htmlFor="typed-message">Typed message</label>
        <textarea
          id="typed-message"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          rows={3}
          maxLength={8000}
          disabled={disabled}
          placeholder="Type a message for this session"
        />
        <button type="submit" className="button primary" disabled={disabled || draft.trim().length === 0}>
          <Send aria-hidden="true" size={16} />
          Send
        </button>
      </form>
      {notice ? <p className="status-text warning" role="status">{notice}</p> : null}
    </section>
  );
}
