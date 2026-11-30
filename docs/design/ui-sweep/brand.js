/*
 * Mockup-only brand switcher. It demonstrates the runtime rules the real shell would follow:
 *   ?logo=wide|square|none|<file in assets/>   which logo to show ("none" falls back to the name)
 *   ?primary=%230f766e                         optional primary color
 * With a primary color set, text on the fill and the color used as text on white are both
 * checked for WCAG AA (4.5:1) and fall back automatically.
 */
(function () {
  const params = new URLSearchParams(location.search);
  const root = document.documentElement;
  const name = "Acme Outdoors";

  const logo = params.get("logo") || "wide";
  const link = document.querySelector(".brand-link");
  const img = document.querySelector(".brand-logo");
  if (link && img) {
    if (logo === "none") {
      const text = document.createElement("span");
      text.className = "brand-name";
      text.textContent = name;
      img.replaceWith(text);
    } else {
      const file = /\.[a-z]+$/i.test(logo) ? logo : `logo-${logo}.svg`;
      img.src = `assets/${file}`;
      document.querySelectorAll(".logo-preview img").forEach((preview) => {
        preview.src = img.src;
      });
    }
  }

  function channel(value) {
    const v = value / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  }
  function luminance([r, g, b]) {
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  }
  function ratio(a, b) {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  }
  function parse(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function css(rgb) {
    return `rgb(${rgb.map(Math.round).join(" ")})`;
  }

  const primary = parse(params.get("primary"));
  if (primary) {
    const white = [255, 255, 255];
    const black = [17, 22, 32];
    const foreground = ratio(primary, white) >= ratio(primary, black) ? white : black;
    // The color is used as text on white, on the sidebar wash and on the 9% tint, so it must pass on all three.
    const wash = [246, 246, 248];
    const tint = primary.map((c) => c * 0.09 + 255 * 0.91);
    const worst = (rgb) => Math.min(ratio(rgb, white), ratio(rgb, wash), ratio(rgb, tint));
    let text = primary;
    for (let i = 0; i < 60 && worst(text) < 4.5; i += 1) {
      text = text.map((c) => c * 0.95);
    }
    root.style.setProperty("--primary", css(primary));
    root.style.setProperty("--primary-foreground", css(foreground));
    root.style.setProperty("--primary-text", css(text));
    root.style.setProperty("--ring", css(text));
    document.querySelectorAll("[data-primary-value]").forEach((el) => {
      el.value = `#${params.get("primary").replace("#", "").toLowerCase()}`;
    });
  }

  const button = document.querySelector(".switcher-btn");
  const panel = document.getElementById("switcher-panel");
  if (button && panel) {
    const set = (open) => {
      panel.hidden = !open;
      button.setAttribute("aria-expanded", String(open));
    };
    button.addEventListener("click", () => set(panel.hidden));
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !panel.hidden) {
        set(false);
        button.focus();
      }
    });
    if (document.body.dataset.switcher === "open") set(true);
  }

  if (params.has("focus")) {
    document.querySelector(".btn-primary")?.focus();
  }
})();
