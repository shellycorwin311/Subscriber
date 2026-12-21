import { useEffect, useState } from "react";
import * as api from "../api/client";

const TYPE_LABELS: Record<string, string> = {
  NOTE: "Note",
  STATUS_CHANGE: "Status",
  ADDRESS_CHANGE: "Address",
  CONTACT_CHANGE: "Contact",
  SUBSCRIPTION_CREATED: "New subscription",
};

export function ActivityTimeline({
  subscriberId,
  refreshKey,
}: {
  subscriberId: string;
  refreshKey: number;
}) {
  const [events, setEvents] = useState<api.ActivityEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);

  async function load() {
    try {
      setEvents(await api.fetchTimeline(subscriberId));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't load the history");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, [subscriberId, refreshKey]);

  async function handleAddNote(e: React.FormEvent) {
    e.preventDefault();
    if (!note.trim()) return;
    setSaving(true);
    try {
      await api.addNote(subscriberId, note);
      setNote("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save the note");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="card" style={{ marginBottom: 32 }}>
      {error && <div className="error-banner">{error}</div>}

      <form onSubmit={handleAddNote} style={{ marginBottom: 16 }}>
        <textarea
          value={note}
          disabled={saving}
          placeholder="Add a note about this subscriber (calls, requests, anything staff should know)"
          onChange={(e) => setNote(e.target.value)}
          rows={3}
          style={{ width: "100%", boxSizing: "border-box", marginBottom: 8 }}
        />
        <button className="btn btn-primary" type="submit" disabled={saving || !note.trim()}>
          {saving ? "Saving…" : "Add note"}
        </button>
      </form>

      {loading ? (
        <p style={{ color: "var(--ink-soft)" }}>Loading…</p>
      ) : events.length === 0 ? (
        <p style={{ color: "var(--ink-soft)" }}>
          Nothing recorded yet. Notes and changes made from now on will show here.
        </p>
      ) : (
        events.map((ev) => (
          <div key={ev.id} style={{ padding: "10px 0", borderTop: "1px solid #e5e2da" }}>
            <div style={{ fontSize: 12, color: "var(--ink-soft)", marginBottom: 2 }}>
              {new Date(ev.createdAt).toLocaleString()} · {TYPE_LABELS[ev.type] ?? ev.type}
              {ev.actorLabel ? ` · ${ev.actorLabel}` : ""}
            </div>
            <div style={{ whiteSpace: "pre-wrap" }}>{ev.summary}</div>
            {ev.changes.map((c) => (
              <div key={c.fieldName} style={{ fontSize: 13, color: "var(--ink-soft)" }}>
                {c.fieldName}: {c.oldValue ?? "(blank)"} → {c.newValue ?? "(blank)"}
              </div>
            ))}
          </div>
        ))
      )}
    </div>
  );
}
