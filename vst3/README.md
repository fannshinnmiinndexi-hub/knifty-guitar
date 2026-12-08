# Knifty Guitar (VST3)

The four guitars of the page as a VST3 instrument for Cubase: Steel, Nylon, Strat (five pickup positions) and Emily. It reads the same banks as the page and follows the same rules: `source/guitar.h` is `js/engine.js` again in C++, `source/fingering.h` is `js/fingering.js`.

Windows, 64-bit. Since 1.2.0 (2026-11-14) its window is the page itself: see "The window" below.

## In Cubase

The plugin starts on **Strat**, a dry electric guitar; the page starts on Steel. For the page's sound, set Guitar to Steel.

Installed at `%LOCALAPPDATA%\Programs\Common\VST3\KniftyGuitar.vst3`, samples inside (266 MB). Cubase finds it at its next start, or after a rescan in the VST Plug-in Manager. Add an instrument track and choose **Knifty Guitar** (vendor Knifty).

A guitar takes a second or two to load. While it loads, notes play from the recordings already in memory. An audio export waits until all of them are.

**Chords mode** (the default). The keyboard is split at note 60, middle C, which Cubase names C3.

- Below C3: the notes held are the chord, any chord, and the lowest is the bass. Two notes or more. The chord stays until the next one, so the keys need not stay down.
- From C3 up, the keys play it:

| Key (Cubase name) | What it does |
|---|---|
| C3, D3 | strum down, up |
| E3, F3 | down, up on the top three strings |
| G3, A3 | muted strum down, up |
| B3 | stop the strings |
| C♯3, D♯3 | palm-muted strum down, up |
| F♯3, G♯3 | the bass string, the string above it |
| C4, D4, E4, F4, G4, A4 | strings 6 to 1, one at a time |

Velocity is how hard. A strum rings as long as its key is held, so the length of the note in the key editor is the length of the chord. A chord and a strum on the same tick are fine: the chord is taken first.

**Melody mode** plays single notes by pitch. Overlapping notes on one string become a hammer-on, pull-off or slide.

Sustain pedal lets ring, the mod wheel adds vibrato, pitch bend bends a whole tone.

## The window

The plugin's window shows the page: `index.html`, `style.css`, `js/main.js` and `js/fingering.js` are copied into the plugin unchanged, through Microsoft's WebView2 (its runtime comes with Windows 10 and 11). Only the page's sound engine is replaced, by `ui/engine.js`: it has the same face as `js/engine.js` but sends everything to the plugin.

- The page's switches and sliders are the plugin's parameters, so Cubase saves and automates them, and when automation moves one, the page moves too. Touch, Key, Sevenths and "Strum when the chord changes" belong to the page only.
- The pads, the neck, the computer keys, the piano and the chord box play the plugin at once, as an on-screen keyboard would. They are not recorded on the MIDI track.
- The neck shows what the plugin plays, from the window or from the MIDI track.
- While the window has the keyboard focus, the keys play the guitar instead of reaching Cubase. Click outside it to give them back.
- The Connect MIDI button and the self-test link are hidden; MIDI comes from Cubase. The long help and the credits are left to the page, and in Chords mode the sound controls sit beside the keys, so the window needs no scrolling.
- **Make a chord** (since 1.3.0, on the page too): click the strings on the neck to place fingers, name it, Keep. Your chords sit under the pads (× forgets one). They are kept on this computer, for every project.
- **Drag a chord to the MIDI track** (since 1.4.0): drag any chord pad, yours too, out of the window onto the track. It becomes a one-bar part with the chord's notes below C3 (the lowest is the bass), which the plugin plays as that chord. Since 1.5.0 the plugin also remembers the shape of a dragged chord: those notes from the MIDI track play that exact fingering again (the last one dragged for the same notes wins; up to 64, saved with the project). The files are in `%TEMP%\Knifty`.

When the page changes, build again: the new files go into the plugin (the target `KniftyGuitarWindow`), then run `install.cmd`.

`webpanel.h` holds the WebView2 window. `WebView2Loader.dll` sits beside the plugin's DLL, with Microsoft's licence in `Resources/WebView2-LICENSE.txt`. The page's settings are kept in `%LOCALAPPDATA%\Knifty\WebView2`.

## Parameters

Guitar, Strat pickup, Mode, Volume, Capo, Hand position and Open strings first (Melody mode), Legato (hammer-on, slide, off), Palm mute, Let ring, Double (two guitars left and right), Takes (cycle, random, one), Strum time, Humanize, and for the two acoustic guitars Room and Resonance. All can be automated and are saved with the project.

The electric guitars are dry: the same signal on both channels, no room, no resonance, nothing limiting it. Put the amp after it.

## What differs from the page

- The acoustic guitars go through the page's safety stage (a soft clip that only acts above 0.6), as on the page; since 2026-11-14, checked against Chrome's own WaveShaperNode with `test/safety_test.mjs`. Six strings struck hard peak at 0.70 and 0.73.
- Notes are placed to the sample; the page schedules them a few milliseconds ahead.
- Working out the shape of a chord it has not met takes 0.2 ms on average and up to 2 ms; after that it is remembered.

## Build and check

Needs CMake, Ninja, MinGW-w64 g++, Steinberg's VST3 SDK (path in `CMakeLists.txt`) and Microsoft's WebView2 SDK: the NuGet package `Microsoft.Web.WebView2` 1.0.4258.31, unpacked into `../../guitar-build/webview2/pkg`. Node and ffmpeg for the checks.

```
cmake -S . -B ../../guitar-build/out -G Ninja -DCMAKE_BUILD_TYPE=Release
ninja -C ../../guitar-build/out                                   # builds, then runs Steinberg's validator
node test/port_test.mjs ../../guitar-build/out/bin/port_test.exe   # the hand against js/fingering.js
../../guitar-build/out/bin/port_test.exe room                     # the room's convolver
node test/safety_test.mjs ../../guitar-build/out/bin/port_test.exe <scratch folder>   # the safety stage against Chrome
node test/check.mjs ../../guitar-build/out          # plays the plugin and measures it
install.cmd                                                       # copies plugin and samples to the VST3 folder
../../guitar-build/out/bin/editor_host.exe ../../guitar-build/out/VST3/Release/KniftyGuitar.vst3 30 midi   # opens the window outside Cubase
```

The built plugin reads the banks from `../bank` (a `bank.path` file in its Resources says where). The installed one carries its own copy; run `install.cmd` again after rebuilding a bank.

What the checks cover: 24,552 chords and 20,000 melody notes give the same fingering as the JavaScript; on every guitar tuning, level against the recording, pluck time, release, strum, mutes, hammer-on, bend, capo; the same notes in blocks of 64 and 512 samples give the same output to the last bit; 44.1, 48 and 96 kHz; a host that does not wait for loading. Not covered: Cubase itself, and how it sounds.

## Files

- `source/plugin.cpp`: the plugin, parameters, MIDI layout, loading thread, the window
- `source/webpanel.h`: a WebView2 page in a child window. `ui/engine.js`: the page's engine, for the plugin
- `source/guitar.h`: banks, voices, resonating strings, room
- `source/fingering.h`: the hand, chord shapes, any-chord solver. `source/json.h`: reads `bank.json`
- `third_party/dr_libs/dr_flac.h`: FLAC decoder by David Reid, public domain or MIT-0
- `test/`: test host and checks

## Credit

The samples keep their licences (see the main README). The Strat banks are from EGFxSet by Hegel Pedroza, Gerardo Meza and Iran R. Roman, doi:10.5281/zenodo.7044411, CC BY 4.0, changed as described there. That credit has to go with the plugin if it is passed on.
