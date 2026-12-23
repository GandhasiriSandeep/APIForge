import type { Tab } from "../requests/tabs";
import { hidesCredentials, type LiveField } from "./reducer";
import type { LiveRequest } from "./use-live";

const NAMES: Record<LiveField, string> = { method: "the method", url: "the URL", headers: "the headers", auth: "the auth", body: "the body", grpc: "the gRPC method" };

type Props = { tab: Tab; request: LiveRequest | undefined; onAlone: (alone: boolean) => void };

/** Who else is editing this request, and a way out. */
export function LiveStatus({ tab, request, onAlone }: Props) {
  if (tab.alone) {
    return (
      <p className="muted live-status">
        Only you see your changes here.
        <button className="link" onClick={() => onAlone(false)}>
          Edit together
        </button>
      </p>
    );
  }
  if (!request?.others.length) return null;
  const { others, lastChange } = request;
  return (
    <>
      <p className="muted live-status">
        <span className="live-dot" aria-hidden="true" />
        <span>Also here: {others.map((p) => p.name).join(", ")}</span>
        <button className="link" onClick={() => onAlone(true)}>
          Edit on your own
        </button>
        {lastChange && <span className="live-change">{`${lastChange.name} changed ${lastChange.fields.map((f) => NAMES[f]).join(" and ")}`}</span>}
      </p>
      {hidesCredentials(tab) && <p className="muted live-status">The others do not see credentials that you type until you save them.</p>}
    </>
  );
}
