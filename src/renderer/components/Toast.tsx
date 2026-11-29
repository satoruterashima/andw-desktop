import { useEffect } from 'react';
import { CheckCircle2, Info, TriangleAlert } from 'lucide-react';

export interface ToastMessage {
  id: number;
  tone: 'success' | 'info' | 'warning';
  text: string;
}

const ICONS = { success: CheckCircle2, info: Info, warning: TriangleAlert };

/** Polite live region. Auto-dismisses after a few seconds (timing is not motion; it is kept when motion is off). */
export function Toast({ message, onDone }: { message: ToastMessage | null; onDone(): void }) {
  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(onDone, 3800);
    return () => window.clearTimeout(timer);
  }, [message, onDone]);
  const Icon = message ? ICONS[message.tone] : null;
  return (
    <div className="toast-region" role="status" aria-live="polite">
      {message && Icon && (
        <div key={message.id} className={`toast toast-${message.tone}`}>
          <Icon aria-hidden="true" />
          <span>{message.text}</span>
        </div>
      )}
    </div>
  );
}
