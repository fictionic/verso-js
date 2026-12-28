import type {GetEnv} from "@verso-js/contract";

/**
 * Settings that are relevant to a deployed Verso server at runtime.
 */
export type DeploymentSettings = {
  /**
   * Hosts permitted to reach the server. Requests whose Host header (or
   * X-Forwarded-Host, when `numTrustedProxies` is more than 0) does not match
   * an entry here are rejected with a 421 Misdirected Request.
   *
   * Matching is case-insensitive and includes the port if present in the
   * header. Entries beginning with `*` match any host ending with the
   * remainder of the string (e.g. `*.example.com` matches `app.example.com`
   * and `foo.bar.example.com`).
   *
   * Must not be empty, unless `allowLoopbackHosts` is true.
   */
  allowedHosts: string[];
  /**
   * If true, `localhost` and `127.0.0.1` (with any port) are always allowed,
   * and `allowedHosts` can be empty.
   *
   * Just a convenience for local development.
   */
  allowLoopbackHosts?: boolean;
  /**
   * The number of trusted reverse proxies in front of the server. Affects only
   * how the incoming HTTP request is presented to route handlers and server
   * interceptors.
   *
   * When greater than 0:
   * - The request's URL (as presented in `ctx.getRequest()` in route handlers /
   *   middleware and `ctx.request` in server interceptors) will have its
   *   hostname and port set by the X-Forwarded-Host and X-Forwarded-Proto
   *   headers, respectively, instead of the Host header.
   * - The request's IP address (as presented in `ctx.ip` in server
   *   interceptors) will be determined by the X-Forwarded-For header, if
   *   present (it will be set as the Nth value from the right).
   *
   * Must be an integer of 0 or more.
   */
  numTrustedProxies: number;
};

const NUM_TRUSTED_PROXIES_VAR = 'NUM_TRUSTED_PROXIES';
const ALLOWED_HOSTS_VAR = 'ALLOWED_HOSTS';

/**
 * Reads deployment settings from the environment.
 * `allowLoopbackHosts` is excluded because it is always passed manually in
 * code.
 */
export function readDeploymentSettings(getEnv: GetEnv): Omit<DeploymentSettings, 'allowLoopbackHosts'> {
  const numTrustedProxies = getEnv(NUM_TRUSTED_PROXIES_VAR);
  return {
    allowedHosts: (getEnv(ALLOWED_HOSTS_VAR) ?? '')
      .split(',')
      .map((host) => host.trim())
      .filter((host) => host !== ''),
    numTrustedProxies: numTrustedProxies === undefined ? 0 : Number(numTrustedProxies),
  };
}

export function validateDeploymentSettings({
  allowedHosts,
  allowLoopbackHosts,
  numTrustedProxies,
}: DeploymentSettings) {
  // dev and preview always allow loopback hosts, so they can run with no list
  if (allowedHosts.length === 0 && !allowLoopbackHosts) {
    throw new Error(`[verso] ${ALLOWED_HOSTS_VAR} must be provided as a comma-delimited list.`);
  }
  if (!Number.isInteger(numTrustedProxies) || numTrustedProxies < 0) {
    throw new Error(`[verso] ${NUM_TRUSTED_PROXIES_VAR}, if provided, must be an integer of 0 or more, not '${numTrustedProxies}'.`);
  }
}
