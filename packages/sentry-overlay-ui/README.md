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
                                     // "interact" also draws the sample
                                     // contacts widgets (made-up names)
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
ui.render(stageEl, payload, host);   // draws tags into stageEl; returns count drawn
ui.clear();                          // empties the layer
```

`host` is `{ width, height }` in pixels (the game window client area); tag
positions are fractions of it.

## Rules

- The layer and every tag element are `pointer-events: none` at all times
  in play mode; in interact mode the HOST decides whether the window takes
  the mouse (the module itself never enables interaction).
- HUD-4: in interact mode the module draws the sample contacts widgets
  (SynthPilotA / SynthPilotB) on top of the payload tags so the player can
  arrange them; play mode draws only the payload. The interact-mode grid,
  "Interact mode" badge and Done button are host elements, not part of the
  module.
- No network, no reader, no lookup: pure drawing from the payload.
- Synthetic fixtures only in tests (SynthPilotA, SynthPilotB, SYNTHORG).
