# Lab Notebook interior review

Captured from the isolated local review fixture. The fixture contains fictional
TNF dose-response notes and does not use a real notebook, account, or Drive
workspace.

- `notebook-entry.png` — populated daily entry in the EasyLab Suite module context
- `notebook-blank.png` — empty daily entry and its first-action choices
- viewport: 1440 × 900
- motion preference: reduced
- browser: bundled Playwright Chromium headless shell 1223
- automated diagnostics: no failed captures, unreachable states, horizontal
  overflow, clipped controls, out-of-bounds controls, or console warnings/errors

The Suite-owned 120 px header is intentionally not duplicated in these module
captures. The module was loaded with `easylabModule=1`, which exercises the same
interior class and reserved-shell layout used by the desktop Suite.
