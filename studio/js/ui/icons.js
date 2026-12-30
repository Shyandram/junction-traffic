// The one icon style of the Studio: 24×24, 1.7 line, round ends, currentColor. Inline SVG, nothing to load.
const PATHS = {
  home: "M3 11.5 12 4l9 7.5M5.5 10v10h13V10",
  place: "M12 21s-6.5-6.2-6.5-11a6.5 6.5 0 0 1 13 0c0 4.8-6.5 11-6.5 11Z M14.3 10a2.3 2.3 0 1 1-4.6 0 2.3 2.3 0 0 1 4.6 0Z",
  roads: "M8 3 4 21M16 3l4 18M12 4v3M12 10.5v3M12 17v3",
  traffic: "M5 16h14v-4l-2-5.500H7L5 12v4Z M5 12h14 M7.500 16v3M16.500 16v3",
  events: "M12 4 21 19.500H3L12 4Z M12 10v4.500 M12 17v.100",
  layers: "m12 4 9 5-9 5-9-5 9-5Z M3 13.500l9 5 9-5",
  analyze: "M4 4v16h16 M8 16v-4M12.500 16V8M17 16v-7",
  play: "M8 5.500v13l10.500-6.500L8 5.500Z",
  pause: "M8.500 5.500v13M15.500 5.500v13",
  stepBack: "M18 5.500v13L8.500 12 18 5.500Z M6 5.500v13",
  stepForward: "M6 5.500v13L15.500 12 6 5.500Z M18 5.500v13",
  reset: "M5 8.500A7.500 7.500 0 1 1 4.500 13 M4.500 4.500v4.500H9",
  close: "M6 6l12 12M18 6 6 18",
  back: "M11 5l-7 7 7 7M4.500 12H20",
  chevron: "m9 6 6 6-6 6",
  select: "m6 4 12 8-5.500 1L15 19.500l-2.500 1L10 14l-4 4V4Z",
  signals: "M8 3h8v18H8z M12 7.500v.100M12 12v.100M12 16.500v.100",
  signs: "m12 3 9 9-9 9-9-9 9-9Z",
  restrict: "M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z M6.500 17.500l11-11",
  connect: "M6 21V11a5 5 0 0 1 5-5h8 M16 3l3 3-3 3 M6 15a5 5 0 0 0 5 3h8 M16 15l3 3-3 3",
  speed: "M4 17a8 8 0 1 1 16 0 M12 17l4-5.500",
  vehicles: "M3 7h11v9H3z M14 10h4l3 3v3h-7 M7 19v.100M17 19v.100",
  timing: "M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z M12 7.500V12l3 2",
  direct: "M6 21V4 M6 5h12l-3 4 3 4H6",
};

// The sentence over every page of results (index.html's page head has the same).
export const TRUST_NOTE = "No independent validation. Use results for comparisons only. Building details, fleet composition and paint schemes are estimates.";

export const iconSvg = name => `<svg class="icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="${PATHS[name] ?? ""}"/></svg>`;

// Fills every <span data-icon="name"> under root.
export function mountIcons(root = document) {
  for (const node of root.querySelectorAll("[data-icon]")) node.innerHTML = iconSvg(node.dataset.icon);
}
