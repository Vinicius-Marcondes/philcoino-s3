@AGENTS.md

## Design: always follow the Philcoino Rebrand canvas

**https://claude.ai/artifact/7rJ58Ynd85txCHFVyqrnWm** — the "Philcoino Rebrand" Design canvas.
It is the design both UIs were rebuilt from, and it is the reference for every visual change to
`app/` and `journal/client/`. Read it with the Artifact tool (`action: "read"`, `path:
"project/<board>.dc.html"`), never with WebFetch or curl.

| Boards | What they are |
|---|---|
| `Components`, `MachineFoundations` | the shared parts and the machine's tokens, type scale and colours — read these first |
| `Machine*` (`LiveReady`, `LiveShot`, `LiveSteam`, `Fault`, `Graph`, `Recipes`, `Scale`, `Settings`, `Desktop`) | the machine panel, `app/` |
| `Main`, `Home`, `Shots`, `Shot`, `Compare`, `Beans`, `Recipes`, `Import`, `SignIn`, `Phone*` | the journal, `journal/client/` |

**Before touching any screen, component or style, read the board for it and match it** — layout,
spacing, radii, type, colour and the states it draws. A new screen or control is composed from
what `Components` already has; do not invent a new colour, font, radius or component style to
get one. If the canvas has nothing close, say so and ask rather than improvising a look.

The canvas is the design; the stylesheets are the values. `app/src/index.css` and
`journal/client/src/index.css` hold the tokens, and the "no hex in a `.ts`/`.tsx`" rule in
`app/AGENTS.md` and `journal/AGENTS.md` still holds — match the canvas *through* those tokens,
never by pasting its hex codes into a component. Where code and canvas disagree on purpose (the
machine's glance-sized readouts, `hot` / `go` / `stop`, START/STOP pinned in one slot), the
reason is written in `docs/04-app.md` "The look" and wins; a disagreement with no written reason
is drift, and the canvas wins.

Do not edit the canvas unless asked. If a change to the UI is deliberate and the canvas should
follow it, say so in the reply.
