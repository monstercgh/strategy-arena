// Strategy Arena - Dual-Mode Persistence Layer
// Priority 1: Local LAN Server (/api/progress)
// Priority 2: Silent fallback to localStorage["strategy_arena_v1"] + JSON import/export

import { createDefaultProfile, SCHEMA_VERSION } from './core.js';

const STORAGE_KEY = 'strategy_arena_v1';

let storageMode = 'detecting'; // 'lan-server' | 'local'

function mergeWithDefault(raw) {
  const def = createDefaultProfile();
  if (!raw || typeof raw !== 'object') return def;
  return {
    ...def,
    ...raw,
    schema_version: raw.schema_version || SCHEMA_VERSION,
    settings: {
      ...def.settings,
      ...(raw.settings || {}),
    },
    regime_mastery: {
      ...def.regime_mastery,
      ...(raw.regime_mastery || {}),
    },
    strategy_mastery: {
      ...def.strategy_mastery,
      ...(raw.strategy_mastery || {}),
    },
    camp: {
      ...def.camp,
      ...(raw.camp || {}),
      completed_lessons: Array.isArray(raw.camp?.completed_lessons)
        ? raw.camp.completed_lessons
        : [],
      lesson_scores: {
        ...(def.camp?.lesson_scores || {}),
        ...(raw.camp?.lesson_scores || {}),
      },
    },
    history: Array.isArray(raw.history) ? raw.history : [],
  };
}

function readLocal() {
  try {
    if (typeof localStorage === 'undefined') return null;
    const txt = localStorage.getItem(STORAGE_KEY);
    if (!txt) return null;
    return mergeWithDefault(JSON.parse(txt));
  } catch {
    return null;
  }
}

function writeLocal(profile) {
  try {
    if (typeof localStorage === 'undefined') return false;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
    return true;
  } catch {
    return false;
  }
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 2000) {
  if (typeof fetch !== 'function') throw new Error('fetch unavailable');
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetch(url, {
      ...options,
      signal: controller ? controller.signal : undefined,
    });
    return res;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function getStorageMode() {
  return storageMode;
}

export async function loadProfile() {
  const host = typeof window !== 'undefined' ? window.location?.hostname || '' : '';
  const isStaticHost = /\.(github\.io|pages\.dev|netlify\.app|vercel\.app)$/i.test(host);
  const isHttp =
    typeof window !== 'undefined' &&
    !isStaticHost &&
    (window.location?.protocol === 'http:' || window.location?.protocol === 'https:');

  if (isHttp) {
    try {
      const res = await fetchWithTimeout('/api/progress', { method: 'GET' }, 1800);
      if (res.ok) {
        const data = await res.json();
        const merged = mergeWithDefault(data);
        storageMode = 'lan-server';
        writeLocal(merged);
        return merged;
      }
    } catch {
      // Silent fallback to localStorage
    }
  }

  storageMode = 'local';
  const local = readLocal();
  if (local) return local;
  const def = createDefaultProfile();
  writeLocal(def);
  return def;
}

export async function saveProfile(profile) {
  const clean = mergeWithDefault({
    ...profile,
    updated_at: new Date().toISOString(),
  });
  writeLocal(clean);

  if (storageMode === 'lan-server') {
    try {
      const res = await fetchWithTimeout(
        '/api/progress',
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(clean),
        },
        2000
      );
      if (res.ok) {
        return { ok: true, mode: 'lan-server' };
      }
    } catch {
      storageMode = 'local';
    }
  }
  return { ok: true, mode: 'local' };
}

export async function resetProfile() {
  if (storageMode === 'lan-server') {
    try {
      const res = await fetchWithTimeout('/api/reset', { method: 'POST' }, 2000);
      if (res.ok) {
        const data = mergeWithDefault(await res.json());
        writeLocal(data);
        return data;
      }
    } catch {
      storageMode = 'local';
    }
  }
  const def = createDefaultProfile();
  writeLocal(def);
  return def;
}

export function exportProfileJson(profile) {
  return JSON.stringify(mergeWithDefault(profile), null, 2);
}

export function parseImportedProfileJson(jsonText) {
  const parsed = JSON.parse(jsonText);
  if (!parsed || typeof parsed !== 'object' || !parsed.regime_mastery) {
    throw new Error('无效的 Strategy Arena 档案 JSON（缺少 regime_mastery 字段）');
  }
  return mergeWithDefault(parsed);
}
