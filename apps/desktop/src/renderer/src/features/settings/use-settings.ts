import type {Profile} from '@n8n-werk/protocol';
import type {
  AppSettings,
  ProviderSummary,
} from '@n8n-werk/protocol/host-api/types';
import {useEffect, useState} from 'react';

import {host} from '@/lib/host';

import {
  operatorMemoryProfile,
  operatorMode,
  profileLinks,
} from './operator-mode';

// Kept across mounts so pages using these hooks render their rows on the first frame instead of jumping once IPC returns.
let cachedSettings: AppSettings | null = null;
let cachedProviders: ProviderSummary[] = [];

/** The app's settings, kept current as any client or the agent changes them. */
export function useSettings(): AppSettings | null {
  const [settings, setSettings] = useState<AppSettings | null>(cachedSettings);
  useEffect(() => {
    const apply = (next: AppSettings) => {
      cachedSettings = next;
      setSettings(next);
    };

    void host.getSettings().then(apply);

    return host.onSettingsChanged(apply);
  }, []);

  return settings;
}

/** Whether the active profile is an operator's, so the coding parts of the app are hidden. */
export function useOperatorMode(): boolean {
  return operatorMode(useSettings());
}

/** The active profile's rail shortcuts. */
export function useProfileLinks(): NonNullable<Profile['links']> {
  return profileLinks(useSettings());
}

/** The operator profile in use when it has a memory of its own; undefined for any other. */
export function useOperatorMemory(): Profile | undefined {
  return operatorMemoryProfile(useSettings());
}

/** The providers n8n Werk can save a key for. */
export function useProviders(): ProviderSummary[] {
  const [providers, setProviders] =
    useState<ProviderSummary[]>(cachedProviders);

  useEffect(() => {
    void host.getProviders().then(next => {
      cachedProviders = next;
      setProviders(next);
    });
  }, []);

  return providers;
}
