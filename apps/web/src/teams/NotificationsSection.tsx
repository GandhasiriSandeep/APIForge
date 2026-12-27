import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { formatTime } from "../layout/format-time";
import { api, type Channel } from "../lib/api";

/** Where a team hears about breaking changes. For its owners and admins only. */
export function NotificationsSection({ token, teamId }: { token: string; teamId: number }) {
  const queryClient = useQueryClient();
  const queryKey = ["channels", teamId];
  const list = useQuery({ queryKey, queryFn: () => api.channels(token, teamId) });
  const change = useMutation({
    mutationFn: (action: () => Promise<unknown>) => action(),
    onSuccess: () => queryClient.invalidateQueries({ queryKey }),
  });
  const test = useMutation({ mutationFn: (channel: Channel) => api.testChannel(token, teamId, channel.id) });
  const busy = change.isPending || test.isPending;
  const error = list.error ?? change.error ?? test.error;

  return (
    <>
      <h2>Notifications</h2>
      <p className="muted">Sent when someone saves a breaking change in a collection that this team owns or that is shared with it.</p>
      <AddChannel
        emailAvailable={list.data?.emailAvailable ?? false}
        busy={busy}
        onAdd={(type, target) => {
          test.reset();
          return change.mutateAsync(() => api.addChannel(token, teamId, type, target));
        }}
      />
      {error && <p role="alert">{error.message}</p>}
      {test.isSuccess && <p role="status">Test message sent to {test.variables.label}.</p>}
      <table className="members">
        <tbody>
          {list.data?.channels.map((channel) => (
            <tr key={channel.id}>
              <td>
                <label>
                  <input
                    type="checkbox"
                    aria-label={`Notify ${channel.label}`}
                    checked={channel.isEnabled}
                    disabled={busy}
                    onChange={(e) => {
                      const isEnabled = e.target.checked;
                      test.reset();
                      change.mutate(() => api.setChannelEnabled(token, teamId, channel.id, isEnabled));
                    }}
                  />{" "}
                  {channel.label}
                </label>
                <LastDelivery channel={channel} />
              </td>
              <td>
                <button
                  className="button quiet"
                  aria-label={`Send a test to ${channel.label}`}
                  disabled={busy}
                  onClick={() => {
                    change.reset();
                    test.mutate(channel);
                  }}
                >
                  Send test
                </button>
                <button
                  className="button quiet"
                  aria-label={`Remove ${channel.label}`}
                  disabled={busy}
                  onClick={() => {
                    test.reset();
                    change.mutate(() => api.removeChannel(token, teamId, channel.id));
                  }}
                >
                  Remove
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

function LastDelivery({ channel: { isEnabled, lastDelivery: last } }: { channel: Channel }) {
  if (!isEnabled) return <div className="muted">Paused</div>;
  if (!last) return null;
  if (last.status === "sent") return <div className="muted">Last notified {formatTime(last.at)}</div>;
  if (last.status === "failed") return <div className="warning">The last notification was not delivered. {last.error}</div>;
  return <div className="muted">{last.error ? `Trying again soon. ${last.error}` : "Sending…"}</div>;
}

type AddProps = { emailAvailable: boolean; busy: boolean; onAdd: (type: Channel["type"], target: string) => Promise<unknown> };

function AddChannel({ emailAvailable, busy, onAdd }: AddProps) {
  const [type, setType] = useState<Channel["type"]>("slack");
  const [target, setTarget] = useState("");
  return (
    <form
      className="detail-form"
      onSubmit={(e) => {
        e.preventDefault();
        // The section shows a failure; keep the text so it can be corrected.
        onAdd(type, target).then(() => setTarget(""), () => {});
      }}
    >
      {emailAvailable && (
        <select
          aria-label="Kind of channel"
          value={type}
          onChange={(e) => {
            setType(e.target.value as Channel["type"]);
            setTarget("");
          }}
        >
          <option value="slack">Slack</option>
          <option value="email">Email</option>
        </select>
      )}
      <label htmlFor="add-channel">{type === "slack" ? "Slack webhook" : "Email address"}</label>
      <input
        id="add-channel"
        type={type === "slack" ? "url" : "email"}
        required
        autoComplete="off"
        placeholder={type === "slack" ? "https://hooks.slack.com/services/…" : "team@example.com"}
        value={target}
        onChange={(e) => setTarget(e.target.value)}
      />
      <button className="button" disabled={busy}>
        Add channel
      </button>
    </form>
  );
}
