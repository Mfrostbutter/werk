import type {McpInfisicalRequest, McpInfisicalStatus} from '@n8n-werk/protocol';
import {useCallback, useEffect, useState} from 'react';

import {host} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';

// Kept across mounts so the section renders its status on the first frame.
let cachedStatus: McpInfisicalStatus | null = null;

/** The Infisical source of MCP secrets, kept current as its values change. Absent on a host without it. */
export function useInfisical() {
  const [status, setStatus] = useState(cachedStatus);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<McpInfisicalRequest['type'] | null>(null);

  const update = useCallback((next: McpInfisicalStatus) => {
    // A test's outcome belongs to the one answer that carried it.
    const {test: _, ...kept} = next;
    cachedStatus = kept;
    setStatus(kept);
  }, []);

  /** Sends a request, showing its error instead of throwing; resolves with the answer when it worked. */
  const run = useCallback(
    async (req: McpInfisicalRequest) => {
      setBusy(req.type);

      try {
        const next = await host.mcpInfisical(req);
        update(next);
        setError(null);

        return next;
      } catch (err) {
        setError(ipcErrorMessage(err));

        return null;
      } finally {
        setBusy(null);
      }
    },
    [update],
  );

  useEffect(() => {
    const refresh = () =>
      void host
        .mcpInfisical({type: 'mcp.infisical.status'})
        .then(update)
        .catch(() => {});

    refresh();

    return host.onMcpChanged(refresh);
  }, [update]);

  return {status, error, busy, run};
}
