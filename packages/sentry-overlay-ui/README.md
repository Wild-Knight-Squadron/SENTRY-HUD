# sentry-overlay-ui (drop-in overlay module)

A drop-in in-game overlay drawing module for SENTRY-family apps. It draws
from a documented data contract only and never depends on name-reader or
lookup code, so SENTRY-Overlay could adopt it later without dragging the
SENTRY-HUD app along.

## Data contract

The host feeds the module one payload object per frame:

```
{
  mode: "play" | "interact",        // optional, default "play";
                                     // "interact" adds the drag surface
                                     // (draggable marks + hooks) to the
                                     // drawn tags
  tags: [                            // optional, default []
    {
      id: string,                    // stable key for the tag
      display: string,               // name shown on the tag
      x: number,                     // 0..1 fraction of the host width
      y: number,                     // 0..1 fraction of the host height
      tone: "good" | "bad" | "neutral" | undefined,  // optional
      lines: [                       // optional info lines under the name
        { text: string, tone?: "good" | "bad" | "neutral" }
      ]
    }
  ]
}
```

Junk in the payload is dropped defensively: the module never throws and
never draws a tag without a usable name or on-screen position.

## API

```
const ui = SentryOverlayUi.create();
ui.render(stageEl, payload, host, cfg);  // draws tags into stageEl; returns count drawn
ui.clear();                              // empties the layer
```

`host` is `{ width, height }` in pixels (the game window client area); tag
positions are fractions of it.

`cfg` (optional) carries the HUD-3 placement options `{ anchor, layout,
gapPx }` plus the HUD-4 correction drag hooks:

- `overrides`: `{ id -> { x, y } }` positions applied before placement (the
  player's arrangement; junk entries leave the tag untouched).
- `onTag(tagEl, entry)`: called once per drawn tag element at the end of an
  interact-mode render, so the host can bind drag listeners. `entry` carries
  `{ tag, placed }`: the normalized tag and its placed box (the layout
  result: left/top/anchor/nameWidth/nameHeight/gap/...), which the host
  needs to invert the anchor mapping when reporting a drag drop.
- `onTagMove(tagEl, ev)`: optional pointermove hook per draggable tag.
- `applyPlacement(node, placed)`: optional applier for one placed box after
  the tag element is inserted. The module default (`placeTagNode`) writes
  the position through the CSSOM (`node.style.left/top = ...`) because the
  SENTRY-HUD overlay page ships `Content-Security-Policy style-src 'self'`,
  which REFUSES inline style attributes: a `style="left:..."` attribute is
  dropped by the browser and the plate sits at the host origin. The
  module therefore emits NO style attribute at all and the host keeps
  `style-src 'self'`.

`SentryOverlayUi.positionForTopLeft(placed, host, left, top)` (pure)
inverts the anchor mapping: it returns the `{ x, y }` anchor-point
fractions that `layoutTag` would place the box at exactly that top-left.
After a drag the host reports this instead of the raw pointer position, so
the stored position round-trips through the current anchor and layout and
the widget stays at the drop place on the next repaint.

In interact mode every drawn tag element carries `data-draggable="1"` so
the host can find it; in play mode elements are fully inert.

## Rules

- The layer and every tag element are `pointer-events: none` at all times
  in play mode; in interact mode the HOST decides whether the window takes
  the mouse (the module itself never enables interaction).
- HUD-4: both modes draw only the payload tags. The made-up sample contacts
  widgets (SynthPilotA / SynthPilotB) were removed (SENTRY-HUD-Source#15):
  arrangement uses the real contacts and filter-list widgets instead. In
  interact mode every drawn tag becomes a drag handle. The interact-mode
  grid, "Interact mode" badge and Done button are host elements, not part
  of the module.
- HUD-4 correction: the module never moves a widget itself. It reports
  drawn tags (cfg.onTag) and applies the host's stored positions
  (cfg.overrides); dragging, persistence and the play-mode "no moving"
  rule live in the host (SENTRY-HUD overlay window). The module exports
  positionForTopLeft (the anchor inverse) so the host can report a drag
  drop in the same coordinate system placement consumes.
- No network, no reader, no lookup: pure drawing from the payload.
- Synthetic fixtures only in tests (SynthPilotA, SynthPilotB, SYNTHORG).
