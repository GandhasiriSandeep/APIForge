import { useState } from "react";
import { api, type DescribeRequest, type GrpcService } from "../lib/api";

export type LoadedMethods = { isLoading: boolean; services?: GrpcService[]; error?: string };

/** The methods last listed for each request tab. */
export function useGrpcMethods(token: string) {
  const [byTab, setByTab] = useState<Record<number, LoadedMethods | undefined>>({});

  async function load(tabId: number, request: DescribeRequest) {
    const loading: LoadedMethods = { isLoading: true };
    // Does nothing when another load was started since.
    const finish = (loaded: LoadedMethods) => setByTab((all) => (all[tabId] === loading ? { ...all, [tabId]: loaded } : all));
    setByTab((all) => ({ ...all, [tabId]: loading }));
    try {
      const result = await api.describeGrpc(token, request);
      finish(result.outcome === "described" ? { isLoading: false, services: result.services } : { isLoading: false, error: result.message });
    } catch (err) {
      finish({ isLoading: false, error: err instanceof TypeError ? "Can’t reach the APIForge server." : (err as Error).message });
    }
  }

  return { byTab, load };
}
