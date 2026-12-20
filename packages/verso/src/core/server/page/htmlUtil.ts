import type {Attrs} from "../../common/handler/PageHeader";

export function renderOpenTag(name: string, attrs: Attrs): string {
  const a = renderAttrs(attrs);
  return `<${name}${a ? ` ${a}` : ''}>`;
}

function renderAttrs(attrs: Attrs): string {
  return Object.entries(attrs).map(([name, value]) => {
    if (!value) return name;
    return `${name}="${escapeHtml(value)}"`;
  }).join(' ');
}

export function escapeHtml(v: string): string {
  return v
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
