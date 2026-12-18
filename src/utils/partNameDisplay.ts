import { useEffect, useState } from 'react';

export type PartDisplayNameMode = 'OFFICIAL' | 'ALIAS' | 'BOTH';

const STORAGE_KEY = 'kpims_part_display_mode_v1';
const MODE_EVENT = 'kpims-part-display-mode-changed';
const REGISTRY_EVENT = 'kpims-part-aliases-updated';

export interface PartAliasEntry {
  id: string;
  code: string;
  name: string;
  shopFloorAlias: string;
}

const aliasById = new Map<string, PartAliasEntry>();
const aliasByCode = new Map<string, PartAliasEntry>();
let registryVersion = 0;

export function getPartDisplayMode(): PartDisplayNameMode {
  if (typeof window === 'undefined') return 'OFFICIAL';
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === 'OFFICIAL' || raw === 'ALIAS' || raw === 'BOTH') {
      return raw;
    }
  } catch {
    // Ignore storage quota/security errors
  }
  return 'OFFICIAL';
}

export function setPartDisplayMode(mode: PartDisplayNameMode): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    // Ignore storage errors
  }
  window.dispatchEvent(new CustomEvent(MODE_EVENT, { detail: { mode } }));
}

export function registerPartAliases(
  parts: Array<{
    id?: string;
    code?: string;
    partCode?: string;
    name?: string;
    partName?: string;
    shopFloorAlias?: string | null;
  }>,
): void {
  if (!Array.isArray(parts)) return;
  let changed = false;

  for (const p of parts) {
    const id = String(p.id || '').trim();
    const code = String(p.code || p.partCode || '').trim();
    const name = String(p.name || p.partName || '').trim();
    const alias = String(p.shopFloorAlias || '').trim();
    if (!id && !code) continue;

    const codeKey = code.toUpperCase();
    const prev = (id ? aliasById.get(id) : undefined) || (codeKey ? aliasByCode.get(codeKey) : undefined);

    if (alias) {
      const entry: PartAliasEntry = {
        id: id || prev?.id || '',
        code: code || prev?.code || '',
        name: name || prev?.name || '',
        shopFloorAlias: alias,
      };
      if (
        !prev ||
        prev.shopFloorAlias !== entry.shopFloorAlias ||
        prev.name !== entry.name ||
        prev.code !== entry.code
      ) {
        changed = true;
      }
      if (entry.id) aliasById.set(entry.id, entry);
      if (entry.code) aliasByCode.set(entry.code.toUpperCase(), entry);
    } else if (prev && p.shopFloorAlias !== undefined) {
      // Explicit empty string cleared the alias
      if (id) aliasById.delete(id);
      if (codeKey) aliasByCode.delete(codeKey);
      changed = true;
    }
  }

  if (changed) {
    registryVersion += 1;
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(REGISTRY_EVENT, { detail: { version: registryVersion } }));
    }
  }
}

export function getPartShopFloorAlias(ref: {
  id?: string | null;
  partId?: string | null;
  code?: string | null;
  partCode?: string | null;
  shopFloorAlias?: string | null;
  partAlias?: string | null;
}): string {
  const direct = String(ref.shopFloorAlias || ref.partAlias || '').trim();
  if (direct) return direct;

  const idKey = String(ref.partId || ref.id || '').trim();
  if (idKey) {
    const found = aliasById.get(idKey);
    if (found?.shopFloorAlias) return found.shopFloorAlias;
  }

  const codeKey = String(ref.partCode || ref.code || '').trim().toUpperCase();
  if (codeKey) {
    const found = aliasByCode.get(codeKey);
    if (found?.shopFloorAlias) return found.shopFloorAlias;
  }

  return '';
}

export function resolvePartDisplayName(
  ref: {
    id?: string | null;
    partId?: string | null;
    code?: string | null;
    partCode?: string | null;
    name?: string | null;
    partName?: string | null;
    shopFloorAlias?: string | null;
    partAlias?: string | null;
  },
  mode?: PartDisplayNameMode,
): string {
  const activeMode = mode ?? getPartDisplayMode();
  const official = String(ref.partName || ref.name || ref.partCode || ref.code || '—').trim();
  const alias = getPartShopFloorAlias(ref);

  if (!alias || activeMode === 'OFFICIAL') {
    return official;
  }
  if (activeMode === 'ALIAS') {
    return alias;
  }
  // BOTH: show shop-floor alias alongside official name cleanly
  if (official && alias.toLowerCase() !== official.toLowerCase()) {
    return `${alias} (${official})`;
  }
  return official;
}

export function matchesPartQuery(
  ref: {
    id?: string | null;
    partId?: string | null;
    code?: string | null;
    partCode?: string | null;
    name?: string | null;
    partName?: string | null;
    sapcoCode?: string | null;
    shopFloorAlias?: string | null;
    partAlias?: string | null;
  },
  query: string,
): boolean {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  const official = String(ref.partName || ref.name || '').toLowerCase();
  const code = String(ref.partCode || ref.code || '').toLowerCase();
  const sapco = String(ref.sapcoCode || '').toLowerCase();
  const alias = getPartShopFloorAlias(ref).toLowerCase();
  return official.includes(q) || code.includes(q) || sapco.includes(q) || alias.includes(q);
}

export function usePartDisplayMode(): {
  mode: PartDisplayNameMode;
  setMode: (next: PartDisplayNameMode) => void;
  aliasVersion: number;
} {
  const [mode, setModeState] = useState<PartDisplayNameMode>(() => getPartDisplayMode());
  const [aliasVersion, setAliasVersion] = useState<number>(() => registryVersion);

  useEffect(() => {
    const onModeChange = () => setModeState(getPartDisplayMode());
    const onRegistryChange = () => setAliasVersion(registryVersion);
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) setModeState(getPartDisplayMode());
    };
    window.addEventListener(MODE_EVENT, onModeChange);
    window.addEventListener(REGISTRY_EVENT, onRegistryChange);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(MODE_EVENT, onModeChange);
      window.removeEventListener(REGISTRY_EVENT, onRegistryChange);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  return {
    mode,
    setMode: setPartDisplayMode,
    aliasVersion,
  };
}
