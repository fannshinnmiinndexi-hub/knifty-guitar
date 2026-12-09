# Knifty Guitar

English | [中文](README.zh.md)

<p>
  <a href="https://github.com/fannshinnmiinndexi-hub/knifty-guitar/releases/latest"><img alt="Version 1.5.0" src="https://img.shields.io/badge/version-1.5.0-d97757?style=flat-square"></a>
  <img alt="VST3, Windows x64" src="https://img.shields.io/badge/VST3-Windows%20x64-3b82c4?style=flat-square">
  <img alt="Plays in the browser" src="https://img.shields.io/badge/browser-Chrome%20%7C%20Edge-3a9f6b?style=flat-square">
  <img alt="Royalty-free samples" src="https://img.shields.io/badge/samples-royalty--free-3a9f6b?style=flat-square">
  <a href="https://claude.com/claude-code"><img alt="Built with Claude Code" src="https://img.shields.io/badge/built%20with-Claude%20Code-d97757?style=flat-square"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-7a7870?style=flat-square"></a>
</p>

Four sampled guitars for the browser and for Cubase, on one engine: two acoustic, two electric recorded direct. The samples are laid out the way Ample Guitar lays its own out; the engine and the page are by Claude. Its sister, [Knifty Harmonies](https://github.com/fannshinnmiinndexi-hub/knifty-harmonies), sings the chords you hold in your own voice, and [Knifty Drums](https://github.com/fannshinnmiinndexi-hub/knifty-drums) makes every drum from sliders and a seed.

<img alt="The Steel guitar on the page: a G chord held on the neck, and the chord pads of C major below it" src="docs/images/hero.png">

## Listen

Click to play in the browser. Am, F, C, G at 90 BPM, strummed down, down, up, up, down, up, then C. Rendered by the page's own engine with every setting at its default; nothing added after.

| Guitar | |
|---|---|
| Steel | [strum-steel.mp3](https://raw.githubusercontent.com/fannshinnmiinndexi-hub/knifty-guitar/main/docs/audio/strum-steel.mp3) |
| Nylon | [strum-nylon.mp3](https://raw.githubusercontent.com/fannshinnmiinndexi-hub/knifty-guitar/main/docs/audio/strum-nylon.mp3) |
| Strat, middle + neck pickups, dry | [strum-strat.mp3](https://raw.githubusercontent.com/fannshinnmiinndexi-hub/knifty-guitar/main/docs/audio/strum-strat.mp3) |
| Emily, dry | [strum-emily.mp3](https://raw.githubusercontent.com/fannshinnmiinndexi-hub/knifty-guitar/main/docs/audio/strum-emily.mp3) |

The same pattern as a MIDI file for the plugin: `examples/guitar-example.mid`.

## Get it

- **Plugin for Cubase** (VST3, Windows 64-bit): download `KniftyGuitar-v1.5.0-win64.zip` from [the latest release](https://github.com/fannshinnmiinndexi-hub/knifty-guitar/releases/latest), unzip, and put `KniftyGuitar.vst3` in your VST3 folder. More in [`vst3/README.md`](vst3/README.md).
- **In the browser**: clone this repository and follow Play below.

## Play

Double-click `play.cmd`, or run `node tools/serve.mjs` and open http://127.0.0.1:8830/.

The page needs the server: a browser will not load samples from `file://`.
Choose the guitar at the top of the page. `?bank=emily` in the address opens one directly; the page remembers the last one.

## The guitars

| Guitar | Bank | What is sampled | Source |
|---|---|---|---|
| Steel | `bank/steel` | 6 strings × 21 places × 3 touches, 375 recordings | Meta Steel Guitar, CC0 |
| Nylon | `bank/nylon` | 6 strings × 20 places × 3 dynamics, 339 recordings | University of Iowa MIS, free for any use |
| Strat | `bank/strat-*` | 6 strings × 23 places, one touch, for each of the five pickup positions, 137 or 138 recordings each | EGFxSet clean tones, CC BY 4.0 |
| Emily | `bank/emily` | every minor third × 4 dynamics × 3 takes, 204 recordings, not per string | Karoryfer Emilyguitar, CC0 |

<table>
<tr><td><img alt="Nylon, with Am9 typed into the Any chord box and placed on the neck" src="docs/images/nylon.png"></td><td><img alt="Strat on the bridge pickup, with the five pickup positions and an E7#9 on the neck" src="docs/images/strat.png"></td></tr>
<tr><td align="center">Nylon: Am9</td><td align="center">Strat, bridge pickup: E7#9</td></tr>
<tr><td><img alt="Emily, with D/F# on the neck" src="docs/images/emily.png"></td><td></td></tr>
<tr><td align="center">Emily: D/F#</td><td></td></tr>
</table>

The electric guitars are dry: the pickup signal as recorded, into the audio interface. The engine adds no room, no resonance and no stereo spread to them, and takes its safety limiter out of their path: the self-test checks that halving the volume gives exactly half the signal. Amp and effects belong to whatever comes after.

What to know about each:

- **Nylon.** The source was recorded 15 to 35 cents flat, with rumble under 60 Hz and digital silence between notes. Each note is tuned by measurement and filtered just below its own fundamental. 14 soft notes were too noisy and are played by a neighbour; one note is absent from the source.
- **Strat.** One recording per note, so velocity changes loudness and not tone. The source files fade out over their last two seconds; the fade is undone as far as it can be, and notes last up to 4.7 s. One file in the neck set is another note than its name says and is left out.
- **Emily.** Four dynamics and three real takes, but the set does not say which string a note was played on. The same recording serves a pitch wherever it lies on the neck, re-pitched by at most a semitone. Notes last 4.2 s. Its release and muted-string samples are not used yet.

## The sample system

| Ample Guitar | Here |
|---|---|
| Every string sampled at every fret | Steel, Nylon and Strat: every string at every fret. Emily: by pitch |
| Velocity layers with thresholds | one to four layers, split where the bank says; loudness follows velocity smoothly across the splits |
| Sample cycle (Each, Round Robin, Random) | real takes take turns where there are any; otherwise a fret's own recording and its two neighbours re-pitched |
| Instrument mode: one note per string | one voice per string; a new pluck stops the old note |
| Capo Logic: the hand decides the fingering | `js/fingering.js`: a five-fret hand position, open strings in first position, moves only as far as needed |
| Poly legato, auto hammer-on and slide | overlapping notes on one string become hammer-on, pull-off or slide |
| Doubled guitars from different samples | second guitar, other side, never the recording the first one plays; each 3 dB quieter, so doubling widens without getting louder |
| Resonance, release, capo, strummer | sympathetic resonance of the open strings (acoustic banks), release time, capo, strum with per-string timing |
| Start time (pick noise before the note) | 8 ms of the pick kept before each pluck |

Sampled: sustained notes only. Made by the engine: palm mute, dead notes, hammer-on, pull-off, slide, doubling, and for the acoustic guitars resonance and room.

Not there yet: natural harmonics, slide in and out, fret and release noises, a strum pattern sequencer, keyswitches for articulations.

## Any chord, and the strum keys

Chords mode holds one chord in the left hand and strums it with the right. There are three ways to choose the chord:

- the ten pads, which are the chords of the key;
- the **Any chord** box: type a name (`Cmaj9`, `F#m11`, `D/F#`, `Bb13`, `E7#9`) and press Enter;
- a MIDI keyboard, or a MIDI track sent to the page. The keyboard is split at middle C (note 60; Cubase calls it C3). Below it, the notes you hold are the chord and the lowest one is the bass. The chord stays until the next one.

From middle C up, the keys strum:

<img alt="The MIDI keyboard: below C3 hold a chord; C3 to B3 strum it (down, up, top three strings, muted, stop; palm-muted, bass string and next string on the black keys); C4 to A4 pick strings 6 to 1" src="docs/images/midi-keys.svg">

| Key | What it does |
|---|---|
| C, D | strum down, up |
| E, F | down, up on the top three strings |
| G, A | muted strum down, up |
| B | stop the strings |
| C♯, D♯ | palm-muted strum down, up |
| F♯, G♯ | the bass string, the string above it |
| next octave, C to A | strings 6 to 1, one at a time |

Velocity is how hard. A strum rings while its key is held, so in a piano roll the length of the note is the length of the chord; the sustain pedal lets it ring on. In Melody mode the same keyboard plays single notes.

`js/fingering.js` finds the shape. Chords a guitarist knows by heart keep their usual shapes. For the rest it tries every way of placing the chord's notes on the six strings within four frets and takes the easiest full one: few fingers, low on the neck, bass on the lowest string, no muddy seconds between low strings. `tools/test-fingering.mjs` checks 888 named chords this way.

**From a DAW.** The plugin in `vst3/` (Knifty Guitar) is the way: same guitars, same split, same strum keys, sound inside the project. See `vst3/README.md`.

The page can also be played from a DAW. It listens to every MIDI input the browser can see. A virtual MIDI cable (loopMIDI on Windows is one) lets a MIDI track in Cubase play the page: send the track to the cable and click Connect MIDI on the page. The sound comes out of the browser, not into the project, so this is for trying parts, not for mixing. It has not been tried here. The split and the strum keys are meant to be the plugin's layout too.

## Bank format, and what carries over to a plugin

A bank is a folder of audio files and one `bank.json` (format 2). Nothing in it is specific to the browser:

- `samples`: one entry per recording: file, the note it is (`n`), where the pluck sits (`on`), gain to the bank's common level (`g`), cents off equal temperament (`c`), and its loudness over time (`env`).
- `strings`: for each string, fret and layer, the list of recordings that can play that place. The engine re-pitches by the difference between the place and the recording's note.
- `layers`, `splits`: the velocity layers and where they change.
- `defaults`: room, resonance and spread the bank wants (all zero for a dry bank). `headroom`: level of the loudest note, set so six strings struck hard stay clean.
- `name`, `variant`, `kind`, `dry`, `pickups`, `tagline`, `about`, `credit`: for the page.

The VST3 plugin in `vst3/` reads the same banks as they are. What ported directly: the bank, the voice rules in `js/engine.js` (layer choice, take cycling, one voice per string, legato, strum timing, doubling) and all of `js/fingering.js`, which has no audio in it. What has to be written again: sample playback and envelopes, which Web Audio does here, plus the resonator and room for the acoustic banks. The checks in `tools/` work on the banks, not the browser, so they stay.

## Files

- `index.html`, `style.css`, `js/main.js`: the page
- `js/engine.js`: the guitar. `js/fingering.js`: where the hand goes, chord shapes. `js/resonance-worklet.js`: the resonating strings
- `bank/<id>/`: the built samples and `bank.json`. `bank/banks.json`: the list the page offers
- `source/`: the downloads the banks are built from. Not in the repository (2.3 GB); only needed to rebuild a bank. Download each set from the links under Samples and credit into the folder `tools/build-bank.mjs` names (`source/meta-steel-guitar/wav`, `source/iowa-mis-guitar/aif`, `source/egfxset-clean/wav/Clean`, `source/karoryfer-emilyguitar/repo/karoryfer.emilyguitar-master`)
- `tools/`: build and checks
- `vst3/`: the plugin for Cubase

## Rebuild and check

```
node tools/build-bank.mjs steel           # one bank: steel, nylon, emily, strat (all five pickups), or all
node tools/build-bank.mjs steel --codec opus   # small files, for putting online
node tools/check-bank.mjs bank/steel      # every file against bank.json
node tools/test-fingering.mjs             # chord shapes and fingering
node tools/headless.mjs selftest emily    # renders that guitar offline and measures it
```

Needs Node and ffmpeg. The checks measure pitch, level and timing. They cannot tell whether it sounds good; ears do that.

## Samples and credit

- **Steel**: Meta Steel Guitar, from [Meta open sound](https://github.com/facebookincubator/Meta-open-sound), CC0 1.0.
- **Nylon**: [University of Iowa Musical Instrument Samples](https://theremin.music.uiowa.edu/MISguitar.html), guitar (Raimundo 118). Free to use for any project, without restriction.
- **Strat**: EGFxSet (clean tones) by Hegel Pedroza, Gerardo Meza and Iran R. Roman, [doi:10.5281/zenodo.7044411](https://doi.org/10.5281/zenodo.7044411), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Changed here: trimmed, the fade-out partly undone, levelled and tuned by measurement, converted to FLAC. This credit must stay with the Strat banks wherever they go, a plugin included.
- **Emily**: [Karoryfer Emilyguitar](https://github.com/sfzinstruments/karoryfer.emilyguitar), played by D. Smolken, CC0 1.0.

## Licence

The code (the page, the engine, the tools and the plugin in `vst3/`) is under the MIT licence, in `LICENSE`. The samples in `bank/` keep their own licences, listed above; none of them asks for royalties. Music made with Knifty Guitar is yours, with nothing owed; for the Strat, give the EGFxSet credit wherever credits are given.

Parts by others in `vst3/`: dr_flac by David Reid (public domain or MIT-0), in `third_party/`; the build also uses Steinberg's VST3 SDK (MIT) and Microsoft's WebView2 SDK (BSD), which are not included. VST is a registered trademark of Steinberg Media Technologies GmbH.
