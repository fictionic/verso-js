import {fillDefaults} from "../../util/object";
import type {DeepPartial} from "../../util/types";

export type ClientConfig = DeepPartial<ClientSettings>;

export type ClientSettings = {
  /**
   * Whether client navigations should reuse existing DOM elements by default
   * (overridable per-navigation via the options passed to naviateTo).
   *
   * Default: false.
   */
  reuseDom: boolean;
};

export type ResolvedClientConfig = {
  settings: ClientSettings;
};

const DEFAULT_CLIENT_SETTINGS: ClientSettings = {
  reuseDom: false,
};

export function fillClientSettings(s?: DeepPartial<ClientSettings>): ClientSettings {
  return fillDefaults(DEFAULT_CLIENT_SETTINGS, s);
}

export function resolveClientConfig(c?: ClientConfig): ResolvedClientConfig {
  return {
    settings: fillClientSettings(c),
  };
}
