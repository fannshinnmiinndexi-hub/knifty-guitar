# Guitar examples

Made 2026-11-14.

## In Cubase

`guitar-example.mid`: put it on an instrument track with Knifty Guitar and set **Guitar to Steel**. The plugin starts on Strat, a dry electric guitar meant to go through an amp. The page starts on Steel.

The file is for Chords mode, 90 BPM: Am, F, C, G, twice. The chord keys sit below C3, and the strums are on C3 (down) and D3 (up), in the pattern down, down, up, up, down, up.

## Listening (`listen/`)

The same notes, Steel, everything else at its default:

- `guitar-page.wav`: the page's engine, rendered in Chrome.
- `guitar-plugin.wav`: the plugin.

They are not identical, because each one humanizes timing and velocity with its own random numbers. On one strum without humanize they peak at 0.329 and 0.328.

`blind/`: the two at the same loudness, in an order picked by chance. `answer.txt` says which is which.
