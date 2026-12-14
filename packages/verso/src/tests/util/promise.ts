export async function tick(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve));
}

export async function rejected(p: Promise<unknown>): Promise<any> {
  return await p.catch((e) => e);
}

// stays pending until the signal aborts, then rejects, as Fetch does. models
// app code that honors the abort signal.
export function untilAborted(signal: AbortSignal): Promise<never> {
  return new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason));
  });
}

