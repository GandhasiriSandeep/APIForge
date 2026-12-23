import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { BrowserRouter } from "react-router";
import { SignIn } from "./auth/SignIn";
import { loadToken, saveToken } from "./auth/token";
import { Workspace } from "./layout/Workspace";
import { ApiError, api } from "./lib/api";

export function App() {
  const [queryClient] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Session />
      </BrowserRouter>
    </QueryClientProvider>
  );
}

function Session() {
  const [token, setToken] = useState(loadToken);
  // Checked once per sign-in. A background check that found an expired session
  // would close the workspace and lose unsaved requests.
  const me = useQuery({ queryKey: ["me", token], queryFn: () => api.me(token!), enabled: token !== null, staleTime: Infinity });

  function changeToken(next: string | null) {
    saveToken(next);
    setToken(next);
  }

  const expired = me.error instanceof ApiError && me.error.status === 401;
  useEffect(() => {
    if (expired) changeToken(null);
  }, [expired]);

  if (token === null || expired) return <SignIn onToken={changeToken} />;
  if (me.data) return <Workspace user={me.data} token={token} onSignOut={() => changeToken(null)} />;
  if (me.isError) {
    return (
      <main className="signin">
        <div className="signin-card">
          <h1>Can’t open your workspace</h1>
          <p role="alert">{me.error.message}</p>
          <button className="button" onClick={() => void me.refetch()}>
            Try again
          </button>
          <button className="button" onClick={() => changeToken(null)}>
            Sign out
          </button>
        </div>
      </main>
    );
  }
  return <main className="signin muted">Opening your workspace…</main>;
}
