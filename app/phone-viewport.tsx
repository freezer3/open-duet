"use client";

import { useEffect } from "react";

const KEYBOARD_MIN_PX = 120;

function focusedField() {
  let focused = document.activeElement;
  while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
  return focused;
}

/** iOS lays the keyboard over the page instead of shrinking it. While it is open, the
 *  shell takes the height that is left and the field being typed in stays in sight. */
export function PhoneViewport() {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport || !window.matchMedia("(pointer: coarse)").matches) return;
    const root = document.documentElement;
    const fit = () => {
      if (viewport.scale > 1.01) return; // the user zoomed in on purpose
      const open = root.clientHeight - viewport.height > KEYBOARD_MIN_PX;
      root.toggleAttribute("data-keyboard", open);
      if (open) {
        root.style.setProperty("--app-height", `${viewport.height}px`);
        root.style.setProperty("--app-top", `${viewport.offsetTop}px`);
      } else {
        root.style.removeProperty("--app-height");
        root.style.removeProperty("--app-top");
      }
    };
    const resize = () => {
      fit();
      if (root.hasAttribute("data-keyboard")) focusedField()?.scrollIntoView({ block: "nearest" });
    };
    viewport.addEventListener("resize", resize);
    viewport.addEventListener("scroll", fit);
    return () => {
      viewport.removeEventListener("resize", resize);
      viewport.removeEventListener("scroll", fit);
    };
  }, []);
  return null;
}
