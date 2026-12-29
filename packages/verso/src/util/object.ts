import type {DeepPartial} from './types';

/**
 * Fills the missing fields of `partial` from `defaults`, recursively.
 * - An undefined field gets the default value.
 * - Plain objects merge. Arrays and other values replace the default.
 * - Only the keys of `defaults` are copied. Other keys are dropped.
 * - The result does not share plain objects with `defaults`.
 */
export function fillDefaults<T extends object>(defaults: T, partial: NoInfer<DeepPartial<T>> | undefined): T {
  const d = defaults as Record<string, unknown>;
  const p = (partial ?? {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(d)) {
    const defaultValue = d[key];
    const partialValue = p[key];
    if (isPlainObject(defaultValue)) {
      out[key] = fillDefaults(defaultValue, partialValue as DeepPartial<object> | undefined);
    } else {
      out[key] = partialValue === undefined ? defaultValue : partialValue;
    }
  }
  return out as T;
}

function isPlainObject(v: unknown): v is object {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
