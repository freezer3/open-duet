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
    // Which kind of field the keyboard was opened for. It stays until the keyboard is gone: a tap on
    // the card's button blurs the field first, and the button must not move from under the finger.
    const markField = () => {
      const field = document.activeElement;
      if (field?.closest(".radar-card-host")) root.setAttribute("data-keyboard", "card");
      else if (!root.hasAttribute("data-keyboard") || field?.matches("input, textarea, select")) root.setAttribute("data-keyboard", "");
    };
    const refocus = () => { if (root.hasAttribute("data-keyboard")) markField(); };
    const fit = () => {
      if (viewport.scale > 1.01) return; // the user zoomed in on purpose
      const open = root.clientHeight - viewport.height > KEYBOARD_MIN_PX;
      if (open) {
        markField();
        root.style.setProperty("--app-height", `${viewport.height}px`);
        root.style.setProperty("--app-top", `${viewport.offsetTop}px`);
      } else {
        root.removeAttribute("data-keyboard");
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
    document.addEventListener("focusin", refocus);
    return () => {
      viewport.removeEventListener("resize", resize);
      viewport.removeEventListener("scroll", fit);
      document.removeEventListener("focusin", refocus);
    };
  }, []);
  return null;
}
