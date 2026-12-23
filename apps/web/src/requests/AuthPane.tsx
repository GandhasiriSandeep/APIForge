import type { AuthDraft, AuthType } from "./tabs";

export function AuthPane({ auth, isGrpc, onChange }: { auth: AuthDraft; isGrpc: boolean; onChange: (auth: AuthDraft) => void }) {
  const field = (label: string, name: "token" | "username" | "password" | "key" | "value", secret = false) => (
    <>
      <label htmlFor={`auth-${name}`}>{label}</label>
      <input
        id={`auth-${name}`}
        type={secret ? "password" : "text"}
        autoComplete="off"
        spellCheck={false}
        value={auth[name]}
        onChange={(e) => onChange({ ...auth, [name]: e.target.value })}
      />
    </>
  );

  return (
    <>
      <div className="type-row">
        <select aria-label="Auth type" value={auth.type} onChange={(e) => onChange({ ...auth, type: e.target.value as AuthType })}>
          <option value="none">No auth</option>
          <option value="bearer">Bearer token</option>
          <option value="basic">Basic auth</option>
          <option value="apikey">API key</option>
        </select>
      </div>
      <div className="fields">
        {auth.type === "bearer" && field("Token", "token", true)}
        {auth.type === "basic" && (
          <>
            {field("Username", "username")}
            {field("Password", "password", true)}
          </>
        )}
        {auth.type === "apikey" && (
          <>
            {field("Name", "key")}
            {field("Value", "value", true)}
            {/* gRPC has no query string, so there it always goes into the metadata. */}
            {!isGrpc && (
              <>
                <label htmlFor="auth-in">Add to</label>
                <select id="auth-in" value={auth.in} onChange={(e) => onChange({ ...auth, in: e.target.value as AuthDraft["in"] })}>
                  <option value="header">Header</option>
                  <option value="query">Query string</option>
                </select>
              </>
            )}
          </>
        )}
      </div>
    </>
  );
}
