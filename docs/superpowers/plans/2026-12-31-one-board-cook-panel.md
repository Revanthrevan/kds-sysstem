# One Board and Cook Panel Implementation Plan

**Goal:** one Smash Board for two POS PCs, with a side panel that shows only what to cook and what is on each tawa.
**Architecture:** batches stay the data model; the server regroups unstarted batches oldest-first and gains finish/undo. The panel is redrawn from `/api/production`. The installer gets a printer-only mode.
**Spec:** `docs/superpowers/specs/2026-12-31-one-board-cook-panel-design.md`

## Global Constraints
- No npm packages. Kitchen actions need no login (role `master`). Touch targets at least 44 px.
- `BUILD` in `src/app.js` and `public/ui.js` change together (11).

## Review Focus
- KOT split over two groups: not ready until the last dosa is cooked.
- Order with an unknown dosa: that dosa never turns ready by itself.
- Undo after the tawa was used again: refused with a clear message.
- A dosa the chosen tawa may not cook: stays in the queue, not lost.
- Main PC unreachable, or its address is this same PC: the installer refuses and changes nothing.

### Task 1: server (`src/batches.js`, `src/orders.js`, `src/app.js`; `test/cookpanel.test.js`)
- [ ] `finish(db, actor, id) -> { batch, changed: [{ id, items: [index] }] }`, `unfinish(db, actor, id, changed)`, `unbegin(db, actor, id)`, `regroup(db, actor)`, `begin(..., { leaveOthers })`, `cannotCook(db, batchId) -> [tawaId]`
- [ ] Routes: `POST /api/batches/:id/finish | undo-finish | undo-begin`, `POST /api/orders/:id/resume`; `held` event; `/ping` gains `prints`

### Task 2: panel and order card (`public/board.js`, `public/app.css`, `public/main.js`, `public/settings.js`)
- [ ] Browser check with two simulated POS PCs, light and dark, phone and tablet widths

### Task 3: installer (`installer/*`, `setup-printer.ps1`, `check-connection.bat`)
- [ ] `/MAIN=<address>` and the matching choice on the first page; `check-main.ps1` exit codes 0 ok, 1 no answer, 2 this same PC
- [ ] Windows tests: second-POS install, KOT reaches the main board, refuse bad address, switch between modes, uninstall
