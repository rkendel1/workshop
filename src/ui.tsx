import { cloneElement, isValidElement, useEffect, useId, useState, type ReactElement, type ReactNode } from "react";
import { describe } from "../shared/rules";

export type Screen = "home" | "chat" | "agents" | "knowledge" | "connections" | "workflows" | "memory" | "runs" | "evaluations" | "settings";

export function ago(at: number | string | undefined | null): string {
  if (at === undefined || at === null) return "";
  const ms = Date.now() - (typeof at === "number" ? at : Date.parse(at));
  const s = Math.round(ms / 1000);
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d < 14 ? `${d} d ago` : new Date(Date.now() - ms).toLocaleDateString();
}

export function ms(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—";
  return n < 1000 ? `${n} ms` : `${(n / 1000).toFixed(1)} s`;
}

export function useTick(): void {
  const [, set] = useState(0);
  useEffect(() => {
    const t = setInterval(() => set((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <strong>{title}</strong>
      {children ? <span className="small" style={{ maxWidth: "52ch" }}>{children}</span> : null}
      {action ? <div style={{ marginTop: 8 }}>{action}</div> : null}
    </div>
  );
}

export function Failure({ error }: { error: unknown }) {
  if (!error) return null;
  return <div className="error" role="alert">{describe(error)}</div>;
}

export function Loading({ label = "Loading" }: { label?: string }) {
  return <div className="empty" aria-busy="true"><span className="small">{label}…</span></div>;
}

/** A button whose action is async: disabled while it runs, its failure shown beside it. */
export function useRun(): { busy: boolean; error: unknown; run: (fn: () => Promise<unknown>) => Promise<boolean>; clear(): void } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return {
    busy,
    error,
    clear: () => setError(null),
    run: async (fn) => {
      setBusy(true);
      setError(null);
      try {
        await fn();
        return true;
      } catch (e) {
        setError(e);
        return false;
      } finally {
        setBusy(false);
      }
    },
  };
}

export function PageHead({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {subtitle ? <p>{subtitle}</p> : null}
      </div>
      {actions ? <div className="row">{actions}</div> : null}
    </div>
  );
}

export function Modal({ title, onClose, children, footer }: { title: string; onClose(): void; children: ReactNode; footer?: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="btn ghost small" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="modal-body">{children}</div>
        {footer ? <div className="modal-foot">{footer}</div> : null}
      </div>
    </div>
  );
}

/** A labelled control. A single input, select or textarea child is linked to its label (and hint) automatically. */
export function Field({ label, hint, children, htmlFor }: { label: string; hint?: ReactNode; children: ReactNode; htmlFor?: string }) {
  const auto = useId();
  const control = isValidElement(children) && typeof children.type === "string" && ["input", "select", "textarea"].includes(children.type);
  const id = htmlFor ?? (control ? ((children.props as { id?: string }).id ?? auto) : undefined);
  const hintId = hint ? `${auto}-hint` : undefined;
  return (
    <div className="field" role={control || htmlFor ? undefined : "group"} aria-label={control || htmlFor ? undefined : label}>
      {id ? <label htmlFor={id}>{label}</label> : <span className="field-label">{label}</span>}
      {control ? cloneElement(children as ReactElement<Record<string, unknown>>, { id, ...(hintId ? { "aria-describedby": hintId } : {}) }) : children}
      {hint ? <span className="hint" id={hintId}>{hint}</span> : null}
    </div>
  );
}

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange(v: boolean): void; label: ReactNode; disabled?: boolean }) {
  return (
    <label className="toggle">
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

export function Status({ status }: { status: string }) {
  const tone = status === "ok" || status === "completed" || status === "ready" || status === "succeeded" ? "ok" : status === "failed" || status === "rejected" || status === "refused" ? "danger" : status === "running" || status === "processing" || status === "queued" || status === "waiting" || status === "proposed" || status === "awaiting_approval" || status === "untested" ? "warn" : "";
  const label = status.replace(/_/g, " ");
  return <span className={`badge ${tone}`}>{label}</span>;
}

/** Multi-select as checkboxes (agents' tools, collections, handoffs). */
export function Checklist({ options, value, onChange, empty }: { options: Array<{ id: string; label: ReactNode; hint?: ReactNode }>; value: string[]; onChange(v: string[]): void; empty?: ReactNode }) {
  if (!options.length) return <span className="small muted">{empty ?? "Nothing to choose yet."}</span>;
  return (
    <div className="stack tight">
      {options.map((o) => (
        <label key={o.id} className="check">
          <input type="checkbox" checked={value.includes(o.id)} onChange={(e) => onChange(e.target.checked ? [...value, o.id] : value.filter((v) => v !== o.id))} />
          <span>{o.label}{o.hint ? <span className="tiny muted"> · {o.hint}</span> : null}</span>
        </label>
      ))}
    </div>
  );
}

/** Navigate inside the app (hash routes: #/chat/<id>, #/runs/<id>, ...). */
export function go(path: string) {
  window.location.hash = `#/${path}`;
}

export function useRoute(): string[] {
  const read = () => window.location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => setRoute(read());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}
