import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useDeferredValue, useState } from "react";
import { NavLink } from "react-router";
import { api } from "../lib/api";

export function MarketplacePanel({ token }: { token: string }) {
  const [text, setText] = useState("");
  const search = useDeferredValue(text.trim());
  const results = useQuery({
    queryKey: ["marketplace", search],
    queryFn: () => api.marketplace(token, search),
    // Keeps the list in place while the next one loads.
    placeholderData: keepPreviousData,
  });

  return (
    <>
      <h2>Marketplace</h2>
      <p className="muted">Collections that people and teams have published for everyone.</p>
      <div className="side-form">
        <input type="search" aria-label="Search the marketplace" placeholder="Search" maxLength={255} value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      {results.isError && <p role="alert">{results.error.message}</p>}
      {results.isPending && <p className="muted">Loading…</p>}
      {results.data?.collections.length === 0 && (
        <p className="muted">{search ? "Nothing matches." : "Nothing is published yet. Admins of a collection can publish it from its page."}</p>
      )}
      <ul className="side-list">
        {results.data?.collections.map((c) => (
          <li key={c.id}>
            <NavLink to={`/marketplace/${c.id}`}>
              <span>
                <strong>{c.name}</strong>
                <span className="listing-about muted">
                  {c.owner}, {c.requestCount} {c.requestCount === 1 ? "request" : "requests"}
                </span>
              </span>
            </NavLink>
          </li>
        ))}
      </ul>
      {results.data?.hasMore && <p className="muted">There are more. Search to narrow the list.</p>}
    </>
  );
}
