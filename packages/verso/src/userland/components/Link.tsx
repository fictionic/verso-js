import {type ComponentPropsWithRef, type MouseEventHandler} from "react";
import type {NavigateOptions} from "../../core/client/controller";
import {navigateTo} from "../util/navigateTo";
import {asURL, isSameOrigin, stripUrlHash} from "../../core/client/url";

export type LinkProps = ComponentPropsWithRef<'a'> & {
  href: string; // required
} & Partial<NavigateOptions>;

export function Link({
  href,
  target,
  onClick,
  reuseDom,
  children,
  ...rest
}: LinkProps) {
  const handleClick: MouseEventHandler<HTMLAnchorElement> = (e) => {
    if (e.defaultPrevented) return;
    if (e.button !== 0) return; // not a left click
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (target && target !== '_self') return;
    const url = asURL(href);
    if (!isSameOrigin(url)) {
      // defer to the browser for cross-origin links
      return;
    }
    if (url.hash && stripUrlHash(url) === stripUrlHash(window.location.href)) {
      // don't do a full inline self-reload; let the browser handle scrolling
      return;
    }
    e.preventDefault();
    navigateTo(href, { reuseDom })
      .catch((err) => {
        console.error("[verso] navigation failed", err);
      });
    onClick?.(e);
  };
  return (
    <a
      href={href}
      onClick={handleClick}
      {...rest}
    >
      {children}
    </a>
  );
}
