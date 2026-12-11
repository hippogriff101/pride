# Pride flag quiz

A Seterra-style quiz for pride flags: find the flag from a wall of cards, or name a flag from four choices. Live at https://pride.yershon.dev.

It's one static page (`index.html`), served by nginx (see `Dockerfile`) on Orchard.

Flags live in the `F` array near the bottom of `index.html` as `[name, set, stripes, extra]`. Stripes are hex colours, top to bottom; `'D60270*2'` makes a stripe twice as tall. `set` is `s` (sexuality & romance), `g` (gender & sex) or `c` (rainbow & community). `extra` draws the Progress chevron, the Demisexual triangle or the Intersex ring.
