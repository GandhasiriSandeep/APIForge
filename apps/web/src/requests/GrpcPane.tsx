import type { GrpcTarget } from "../lib/api";
import type { LoadedMethods } from "./use-grpc-methods";

type Props = {
  grpc: GrpcTarget;
  message: string;
  loaded: LoadedMethods | undefined;
  onChange: (grpc: GrpcTarget, message: string) => void;
  /** Lists the methods in these files or, without any, those of the server. */
  onLoad: (protos: GrpcTarget["protos"]) => void;
};

export function GrpcPane({ grpc, message, loaded, onChange, onLoad }: Props) {
  const services = loaded?.services ?? [];
  const find = ({ service, method }: Pick<GrpcTarget, "service" | "method">) => services.find((s) => s.name === service)?.methods.find((m) => m.name === method);
  const current = find(grpc);
  const { protos } = grpc;

  function choose(path: string) {
    const [service = "", method = ""] = path.split("/");
    const isUntouched = !message.trim() || message === current?.example;
    onChange({ ...grpc, service, method }, isUntouched ? (find({ service, method })?.example ?? message) : message);
  }

  function setProtos(next: GrpcTarget["protos"]) {
    onChange({ ...grpc, protos: next }, message);
    if (next.length > 0) onLoad(next);
  }

  async function add(files: File[]) {
    const added = await Promise.all(files.map(async (f) => ({ name: f.name, content: await f.text() })));
    setProtos([...protos.filter((p) => !added.some((a) => a.name === p.name)), ...added]);
  }

  return (
    <>
      <div className="type-row grpc-row">
        <select aria-label="gRPC method" value={grpc.service && `${grpc.service}/${grpc.method}`} onChange={(e) => choose(e.target.value)}>
          <option value="" disabled>
            Choose a method
          </option>
          {grpc.service && !current && <option value={`${grpc.service}/${grpc.method}`}>{`${grpc.service}/${grpc.method}`}</option>}
          {services.map((s) => (
            <optgroup key={s.name} label={s.name}>
              {s.methods.map((m) => (
                <option key={m.name} value={`${s.name}/${m.name}`}>
                  {m.name}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <button className="button" disabled={loaded?.isLoading} onClick={() => onLoad(protos)}>
          {protos.length > 0 ? "Load methods from files" : "Load methods from server"}
        </button>
        <label className="file-picker">
          <span className="file-button">Choose .proto files</span>
          <input
            type="file"
            aria-label="Choose .proto files"
            accept=".proto"
            multiple
            onChange={(e) => {
              const files = [...(e.target.files ?? [])];
              // Cleared so that the same file can be chosen again after it changed.
              e.target.value = "";
              if (files.length) void add(files);
            }}
          />
        </label>
        {protos.map((p) => (
          <span key={p.name} className="proto-file">
            {p.name}
            <button className="link" aria-label={`Remove ${p.name}`} onClick={() => setProtos(protos.filter((other) => other !== p))}>
              Remove
            </button>
          </span>
        ))}
      </div>
      {loaded?.isLoading && <p className="muted">Loading methods…</p>}
      {loaded?.error && <p role="alert">{loaded.error}</p>}
      {loaded?.services?.length === 0 && <p className="muted">No services were found.</p>}
      {current && (current.clientStreaming || current.serverStreaming) && (
        <p className="muted">
          {current.clientStreaming && "This method takes a stream: write a JSON list to send several messages. "}
          {current.serverStreaming && "It answers with a stream, shown as a list once it ends."}
        </p>
      )}
      <textarea aria-label="Message" placeholder="Message as JSON" spellCheck={false} value={message} onChange={(e) => onChange(grpc, e.target.value)} />
    </>
  );
}
