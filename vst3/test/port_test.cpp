// Prints what the C++ hand does, for comparing with js/fingering.js (see port_test.mjs).
//   port_test chords   every set of 2 to 6 pitch classes, every bass in it, capo 0 and 3: the shape and the root
//   port_test hand     a long run of notes through the melody hand
//   port_test room     the room's convolver against the plain sum it stands for
//   port_test safety in.f32 out.f32   the safety stage on raw floats (see safety_test.mjs)
#include "../source/guitar.h"
#include <chrono>
#include <cstdio>
#include <cstring>

static uint32_t seed = 12345;
static double rnd () { seed = seed * 1664525u + 1013904223u; return seed / 4294967296.0; }

int main (int argc, char** argv)
{
	const bool chords = argc < 2 || !std::strcmp (argv[1], "chords");
	if (chords) {
		double worst = 0, sum = 0; int count = 0;
		for (int mask = 1; mask < 4096; mask++) {
			int bits = 0;
			for (int i = 0; i < 12; i++) bits += (mask >> i) & 1;
			if (bits < 2 || bits > 6) continue;
			for (int bass = 0; bass < 12; bass++) {
				if (!((mask >> bass) & 1)) continue;
				int pcs[12], n = 0;
				for (int k = 0; k < 12; k++) { const int pc = (bass + k) % 12; if ((mask >> pc) & 1) pcs[n++] = pc; }
				for (int capo : {0, 3}) {
					fing::Chord c;
					const auto t0 = std::chrono::steady_clock::now ();
					const bool ok = fing::fingerChord (pcs, n, bass, capo, capo ? 22 : 20, c);
					const double ms = std::chrono::duration<double, std::milli> (std::chrono::steady_clock::now () - t0).count ();
					worst = std::max (worst, ms); sum += ms; count++;
					printf ("%d %d %d:", mask, bass, capo);
					if (!ok) printf (" none\n");
					else { for (int f : c.frets) printf (" %d", f); printf (" | %d\n", c.id.root); }
				}
			}
		}
		fprintf (stderr, "%d chords, %.3f ms each on average, slowest %.3f ms\n", count, sum / count, worst);
		return 0;
	}
	if (!std::strcmp (argv[1], "safety") && argc > 3) {
		static guitar::Engine e; e.setSampleRate (48000);
		FILE* f = fopen (argv[2], "rb"); std::vector<float> x; float v; while (fread (&v, 4, 1, f) == 1) x.push_back (e.safety (v)); fclose (f);
		f = fopen (argv[3], "wb"); fwrite (x.data (), 4, x.size (), f); fclose (f);
		return 0;
	}
	if (!std::strcmp (argv[1], "room")) {
		for (double sr : {44100.0, 48000.0, 96000.0}) {
			const int block = 256 << (int)std::floor (std::log2 (sr / 44100));
			std::vector<float> whole[2], cut[2];
			guitar::makeRoom (sr, 0, whole); guitar::makeRoom (sr, block, cut);
			guitar::Convolver c; c.set (cut[0], block);
			// a few clicks in, the plain sum out
			const int n = (int)whole[0].size () + 3000; const int at[3] = {0, 777, 2500}; const float amp[3] = {1, -0.5f, 0.25f};
			double worst = 0, peak = 0, e = 0;
			for (float v : whole[0]) e += (double)v * v;
			for (int i = 0; i < n; i++) {
				float x = 0, want = 0;
				for (int k = 0; k < 3; k++) { if (i == at[k]) x = amp[k]; if (i >= at[k] && i - at[k] < (int)whole[0].size ()) want += amp[k] * whole[0][i - at[k]]; }
				const float y = c.tick (x);
				worst = std::max (worst, (double)std::fabs (y - want)); peak = std::max (peak, (double)std::fabs (want));
			}
			printf ("%g Hz: block %d, room energy %.4f (Web Audio's scale gives %.4f), largest error %.2e against a peak of %.4f\n", sr, block, std::sqrt (e), std::sqrt (std::floor (sr * 1.1)) * 0.00125 * 44100 / sr, worst, peak);
		}
		return 0;
	}
	fing::Hand hand;
	for (int s = 0; s < 6; s++) hand.maxFret[s] = 20 + (s % 3);
	for (int i = 0; i < 20000; i++) {
		if (i % 500 == 0) { hand.capo = (int)(rnd () * 6); hand.setPosition (1 + (int)(rnd () * 12)); hand.openFirst = rnd () < 0.3; }
		const int midi = 38 + (int)(rnd () * 52);
		bool held[6], ringing[6];
		for (int s = 0; s < 6; s++) { held[s] = rnd () < 0.15; ringing[s] = rnd () < 0.3; }
		const fing::Place p = hand.choose (midi, held, ringing);
		if (p.ok ()) printf ("%d: %d %d pos %d\n", midi, p.s, p.fret, hand.pos); else printf ("%d: none\n", midi);
	}
	return 0;
}
