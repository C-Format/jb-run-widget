// Launch-configuration schemas that installed debuggers contribute (contributes.debuggers), used to
// build a form for any configuration type.
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { DebuggerInfo, PropSchema } from './shared/protocol';

interface Contributed {
  type?: string;
  label?: string;
  configurationAttributes?: {
    launch?: { properties?: Record<string, PropSchema>; required?: string[] };
    attach?: { properties?: Record<string, PropSchema>; required?: string[] };
  };
}

export function collectDebuggers(): DebuggerInfo[] {
  const byType = new Map<string, DebuggerInfo>();
  for (const ext of vscode.extensions.all) {
    const list: Contributed[] = ext.packageJSON?.contributes?.debuggers ?? [];
    if (!list.length) continue;
    const nls = loadNls(ext.extensionPath);
    for (const d of list) {
      if (!d.type) continue;
      const label = d.label ? localize(d.label, nls) : undefined;
      const info = byType.get(d.type) ?? { type: d.type, label: label ?? d.type };
      if (label && info.label === d.type) info.label = label;
      for (const request of ['launch', 'attach'] as const) {
        const attrs = d.configurationAttributes?.[request];
        if (attrs?.properties) {
          info[request] = {
            properties: { ...info[request]?.properties, ...localizeProps(attrs.properties, nls) },
            required: attrs.required ?? info[request]?.required,
          };
        }
      }
      byType.set(d.type, info);
    }
  }
  // type "*" adds properties to every debugger (e.g. serverReadyAction from the built-in debug-server-ready).
  const common = byType.get('*');
  byType.delete('*');
  if (common) {
    for (const info of byType.values()) {
      for (const request of ['launch', 'attach'] as const) {
        const extra = common[request]?.properties;
        if (extra && info[request]) info[request] = { ...info[request]!, properties: { ...extra, ...info[request]!.properties } };
      }
    }
  }
  return [...byType.values()].sort((a, b) => a.label.localeCompare(b.label));
}

/** English strings for "%key%" placeholders (package.nls.json of the extension). */
function loadNls(extensionPath: string): Record<string, string> {
  try {
    const json = JSON.parse(fs.readFileSync(path.join(extensionPath, 'package.nls.json'), 'utf8'));
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(json)) {
      if (typeof v === 'string') out[k] = v;
      else if (v && typeof v === 'object' && typeof (v as { message?: unknown }).message === 'string') out[k] = (v as { message: string }).message;
    }
    return out;
  } catch {
    return {};
  }
}

function localize(s: string, nls: Record<string, string>): string | undefined {
  const m = /^%(.+)%$/.exec(s);
  return m ? nls[m[1]] : s;
}

function localizeProps(props: Record<string, PropSchema>, nls: Record<string, string>): Record<string, PropSchema> {
  const out: Record<string, PropSchema> = {};
  for (const [k, v] of Object.entries(props)) {
    if (!v || typeof v !== 'object') continue;
    const clean: PropSchema = { ...v };
    for (const field of ['description', 'markdownDescription', 'deprecationMessage'] as const) {
      const text = clean[field];
      if (typeof text === 'string') {
        const value = localize(text, nls);
        if (value) clean[field] = value;
        else delete clean[field];
      }
    }
    if (Array.isArray(clean.enumDescriptions)) {
      clean.enumDescriptions = clean.enumDescriptions.map((d) => (typeof d === 'string' ? localize(d, nls) ?? '' : ''));
    }
    out[k] = clean;
  }
  return out;
}
