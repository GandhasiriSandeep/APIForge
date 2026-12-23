import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../lib/api";
import { Logo } from "../layout/icons";
import { ssoLoginHref } from "./token";

export function SignIn({ onToken }: { onToken: (token: string) => void }) {
  const config = useQuery({ queryKey: ["config"], queryFn: api.config });

  return (
    <main className="signin">
      <div className="signin-card">
        <Logo size={36} />
        <h1>Sign in to APIForge</h1>
        {config.isPending && <p className="muted">Loading…</p>}
        {config.isError && (
          <>
            <p role="alert">Can’t reach the APIForge server.</p>
            <button className="button" onClick={() => void config.refetch()}>
              Try again
            </button>
          </>
        )}
        {config.data?.authMode === "sso" && (
          <a className="button primary" href={ssoLoginHref(config.data.ssoLoginUrl)}>
            Continue with SSO
          </a>
        )}
        {config.data?.authMode === "dev" && <DevSignIn onToken={onToken} />}
      </div>
    </main>
  );
}

function DevSignIn({ onToken }: { onToken: (token: string) => void }) {
  const [email, setEmail] = useState("");
  const signIn = useMutation({ mutationFn: api.devToken, onSuccess: ({ token }) => onToken(token) });

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        signIn.mutate(email);
      }}
    >
      <label htmlFor="email">Work email</label>
      <input id="email" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
      {signIn.isError && <p role="alert">{signIn.error.message}</p>}
      <button className="button primary" disabled={signIn.isPending}>
        Sign in
      </button>
      <p className="muted">This is a development server. Any email address works.</p>
    </form>
  );
}
