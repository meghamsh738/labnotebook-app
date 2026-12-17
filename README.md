# EasyLab Lab Notebook

Local notebook for daily entries, formatted text, editable workbooks, drawings, images, attachments and protocols. The Mac EasyLab Suite hosts the notebook alongside its other tools.

## Workspace storage

In EasyLab Next, choose **Workspace folder** from the Suite launcher to keep records and attachments together on a local disk or mounted network drive. Each folder has its own workspace. The launcher can reopen the selected folder on startup. If a drive disconnects, keep the app open, reconnect it and retry saving. Close other EasyLab sessions using the same workspace before switching to it.

Existing notebook data remains in its original storage until explicitly imported or restored. Use the notebook's local backup export and restore controls to move a portable copy. Keep a separate backup of important work.

## Development

From this repository, install dependencies with `npm ci`. Run the web app with `npm --prefix web run dev` and build with `npm --prefix web run build`. Run checks with `npm --prefix web run lint` and `npm --prefix web run test:e2e`. The Suite integrates the built notebook through its module sync script.

License: All Rights Reserved. See `LICENSE`.
