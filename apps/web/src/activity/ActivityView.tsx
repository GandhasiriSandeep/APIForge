import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { formatTime } from "../layout/format-time";
import { api, type ActivityKind } from "../lib/api";
import { describe } from "./describe";

/** The audit log of one team, or of the whole server when `teamId` is null. */
export function ActivityView({ token, teamId }: { token: string; teamId: number | null }) {
  const [show, setShow] = useState<ActivityKind>("changes");
  const activity = useInfiniteQuery({
    queryKey: ["activity", teamId, show],
    queryFn: ({ pageParam }) => api.activity(token, teamId, show, pageParam),
    initialPageParam: null as number | null,
    getNextPageParam: (page) => page.nextBefore,
  });
  const entries = activity.data?.pages.flatMap((p) => p.entries) ?? [];

  return (
    <main className="detail">
      <div className="versions-head">
        <h1>Activity</h1>
        {teamId !== null && (
          <Link className="button" to={`/teams/${teamId}`}>
            Back to the team
          </Link>
        )}
      </div>
      <p className="muted">
        {teamId === null ? "What people did in every team and in personal collections and environments." : "What people did in this team and its collections and environments."} Values
        of variables are never recorded.
      </p>
      <div className="detail-form">
        <label htmlFor="activity-show">Show</label>
        <select id="activity-show" value={show} onChange={(e) => setShow(e.target.value as ActivityKind)}>
          <option value="changes">Changes</option>
          <option value="secrets">Use of secrets</option>
        </select>
      </div>
      {activity.isError && <p role="alert">{activity.error.message}</p>}
      {activity.isPending && <p className="muted">Loading…</p>}
      {activity.isSuccess && entries.length === 0 && <p className="muted">Nothing yet.</p>}
      <ul className="activity">
        {entries.map((e) => (
          <li key={e.id}>
            <span>
              <strong>{e.actor ?? "APIForge"}</strong> {describe(e)}
            </span>
            <time className="muted" dateTime={e.at}>
              {formatTime(e.at)}
            </time>
          </li>
        ))}
      </ul>
      {activity.hasNextPage && (
        <button className="button" disabled={activity.isFetchingNextPage} onClick={() => void activity.fetchNextPage()}>
          Show older
        </button>
      )}
    </main>
  );
}
