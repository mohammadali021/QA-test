import { useEffect, useState } from "react";
import { api } from "../api";
import { normalizeSetupFromApi, type IntegrationSetup } from "../lib/setups";
import { normalizeTokenFromApi, type IntegrationToken } from "../lib/tokens";
import type { RunSummary, ServiceInfo } from "../types";
import SetupsSection from "./SetupsSection";
import TokensSection from "./TokensSection";
import StatusBanner from "./StatusBanner";

interface Props {
  userId: number;
  services: ServiceInfo[];
  onRunStarted?: (run: RunSummary) => void;
}

export default function SetupsPanel({ userId, services, onRunStarted }: Props) {
  const [setups, setSetups] = useState<IntegrationSetup[]>([]);
  const [tokens, setTokens] = useState<IntegrationToken[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    Promise.all([
      api.listSetups(),
      api.listTokens().catch(() => [] as IntegrationToken[]),
    ])
      .then(([setupsData, tokensData]) => {
        if (cancelled) return;
        setSetups(setupsData.map(normalizeSetupFromApi));
        setTokens(tokensData.map(normalizeTokenFromApi));
      })
      .catch((e) => {
        if (!cancelled) setMessage(String(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (loading) {
    return <div className="card text-slate-400">در حال بارگذاری Setup و Token...</div>;
  }

  return (
    <div className="space-y-10">
      {message ? <StatusBanner message={message} onDismiss={() => setMessage("")} /> : null}
      <SetupsSection
        userId={userId}
        services={services}
        setups={setups}
        onSetupsChange={setSetups}
        onRunStarted={onRunStarted}
      />
      <TokensSection
        userId={userId}
        services={services}
        tokens={tokens}
        onTokensChange={setTokens}
        onRunStarted={onRunStarted}
      />
    </div>
  );
}
