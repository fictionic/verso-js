/**
 * Only because this behavior cannot be stubbed in jsdom.
 */
export function setWindowLocation(href: string) {
  window.location.href = href;
}

