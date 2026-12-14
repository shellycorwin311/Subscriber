import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import * as api from "../api/client";
import { StatusPill } from "../components/StatusPill";

export function SubscribersPage() {
  const [query, setQuery] = useState("");
  const [subscribers, setSubscribers] = useState<api.Subscriber[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [activeQuery, setActiveQuery] = useState("");
  const navigate = useNavigate();

  useEffect(() => {
    runSearch("", 1);
  }, []);

  async function runSearch(q: string, p = 1) {
    setLoading(true);
    setError(null);
    try {
      const results = await api.searchSubscribers(q, p);
      setSubscribers(results);
      setPage(p);
      setActiveQuery(q);
      window.scrollTo(0, 0);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Search failed");
    } finally {
      setLoading(false);
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    runSearch(query, 1);
  }

  return (
    <div>
      <div className="page-header">
        <h1>Subscribers</h1>
      </div>

      <form onSubmit={handleSubmit} style={{ marginBottom: 24, display: "flex", gap: 8 }}>
        <input
          type="text"
          placeholder="Search by name, email, phone, or account number"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          style={{ flex: 1, maxWidth: 400 }}
        />
        <button className="btn btn-secondary" type="submit">
          Search
        </button>
      </form>

      {error && <div className="error-banner">{error}</div>}

      {loading ? (
        <p style={{ color: "var(--ink-soft)" }}>Searching…</p>
      ) : subscribers.length === 0 ? (
        <div className="empty-state">No subscribers match that search.</div>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Acct #</th>
              <th>Name</th>
              <th>Email</th>
              <th>Papers</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {subscribers.map((s) => (
              <tr
                key={s.id}
                className="clickable"
                onClick={() => navigate(`/subscribers/${s.id}`)}
              >
                <td className="tabular">
                  {s.subscriptions
                    .map((sub) => sub.newzwareSubNum)
                    .filter((n) => n != null)
                    .join(", ") || "—"}
                </td>
                <td>
                  {s.firstName} {s.lastName}
                </td>
                <td>{s.email}</td>
                <td>{s.subscriptions.map((sub) => sub.paper.name).join(", ") || "—"}</td>
                <td>
                  {s.subscriptions.length === 0 ? (
                    "—"
                  ) : (
                    <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                      {s.subscriptions.map((sub) => (
                        <StatusPill key={sub.id} status={sub.status} />
                      ))}
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {!loading && (page > 1 || subscribers.length >= 25) && (
        <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 16 }}>
          <button
            className="btn btn-secondary"
            type="button"
            disabled={page <= 1}
            onClick={() => runSearch(activeQuery, page - 1)}
          >
            Previous
          </button>
          <span style={{ color: "var(--ink-soft)" }}>Page {page}</span>
          <button
            className="btn btn-secondary"
            type="button"
            disabled={subscribers.length < 25}
            onClick={() => runSearch(activeQuery, page + 1)}
          >
            Next
          </button>
        </div>
      )}
    </div>
  );
}
