// The guitar of js/engine.js, without a browser under it.
//
//   Bank       a folder of recordings and its bank.json, read as the page reads it
//   Engine     one voice per string, the hand, plucks, legato, strums, doubling: the rules of engine.js,
//              and the sample playback, envelopes, resonating strings and room that Web Audio did there
//
// Include this in one source file only (it carries the FLAC decoder).
#pragma once
#define DR_FLAC_IMPLEMENTATION
#define DR_FLAC_NO_STDIO
#include "../third_party/dr_libs/dr_flac.h"
#include "fingering.h"
#include "json.h"

#include <atomic>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <memory>
#include <sstream>

namespace guitar {

static const double PI = 3.14159265358979323846;
inline double lin (double d) { return std::pow (10.0, d / 20); }
inline double clampd (double v, double a, double b) { return std::min (b, std::max (a, v)); }

// ------------------------------------------------------------------ bank

struct Sample {
	std::string file;
	int n = 0, layer = 0, s = -1, fr = -1;       // the note it is, its layer, and the string and fret it was played on (if the source says)
	double on = 0, len = 0, g = 1, l = 0, c = 0; // where the pluck sits, length, gain to the common level, level, cents off
	double env[8] = {};
	std::atomic<const int16_t*> data {nullptr};  // set once the recording is in memory
	int frames = 0;
	std::vector<int16_t> pcm;
};

struct Bank {
	std::filesystem::path dir;
	bool dry = false;
	int layers = 1, count = 0, open[6] = {40, 45, 50, 55, 59, 64}, frets = 20;
	std::vector<int> splits;
	double room = 0, resonance = 0, spread = 0, headroom = -12, srcRate = 48000;
	std::vector<double> envTimes;
	std::unique_ptr<Sample[]> samples;
	std::vector<std::vector<std::vector<int>>> grid[6]; // grid[string][fret][layer]: the recordings that can play that place
	std::atomic<bool> complete {false};

	const std::vector<int>& takes (int s, int fret, int layer) const
	{
		static const std::vector<int> none;
		if (s < 0 || s > 5 || fret < 0 || fret >= (int)grid[s].size () || layer < 0 || layer >= (int)grid[s][fret].size ()) return none;
		return grid[s][fret][layer];
	}
	int maxFret (int s) const { return (int)grid[s].size () - 1; }
	bool own (int i, int s, int fret) const { return samples[i].s == s && samples[i].fr == fret; }
	bool ready (int i) const { return samples[i].data.load (std::memory_order_acquire) != nullptr; }

	// The loaded recording closest to the one wanted: same string always, then the nearest pitch or layer.
	int nearest (int s, int fret, int layer) const
	{
		int best = -1; double bestCost = 1e30;
		const int want = open[s] + fret;
		for (int f = std::max (0, fret - 4); f <= std::min (maxFret (s), fret + 4); f++)
			for (const auto& list : grid[s][f]) for (int i : list) {
				if (!ready (i)) continue;
				const Sample& e = samples[i];
				const double nut = e.fr >= 0 && (e.fr == 0) != (fret == 0) ? 3 : 0;
				const double cost = std::abs (want - e.n) + std::abs (e.layer - layer) * 0.6 + nut;
				if (cost < bestCost) { bestCost = cost; best = i; }
			}
		return best;
	}
};
typedef std::shared_ptr<Bank> BankPtr;

inline bool readFile (const std::filesystem::path& p, std::string& out)
{
	std::ifstream f (p, std::ios::binary);
	if (!f) return false;
	std::ostringstream ss; ss << f.rdbuf ();
	out = ss.str ();
	return true;
}

// Read bank.json. The recordings themselves come later, one by one (loadSample).
inline BankPtr readBank (const std::filesystem::path& dir)
{
	std::string text;
	if (!readFile (dir / "bank.json", text)) return nullptr;
	json::Value j;
	if (!json::Parser (text).parse (j) || j["format"].number () != 2) return nullptr;
	auto b = std::make_shared<Bank> ();
	b->dir = dir;
	b->dry = j["dry"].number () != 0;
	b->layers = (int)j["layers"].size ();
	for (const auto& v : j["splits"].arr) b->splits.push_back ((int)v.num);
	b->room = j["defaults"]["room"].number (); b->resonance = j["defaults"]["resonance"].number (); b->spread = j["defaults"]["spread"].number ();
	b->headroom = j["headroom"].number (-12);
	b->srcRate = j["sampleRate"].number (48000);
	for (const auto& v : j["envTimes"].arr) b->envTimes.push_back (v.num);
	const auto& S = j["samples"].arr;
	b->count = (int)S.size ();
	b->samples.reset (new Sample[b->count ? b->count : 1]);
	for (int i = 0; i < b->count; i++) {
		Sample& m = b->samples[i]; const json::Value& v = S[i];
		m.file = v["f"].str; m.n = (int)v["n"].number (); m.layer = (int)v["v"].number ();
		m.s = v.has ("s") ? (int)v["s"].number () : -1; m.fr = v.has ("fr") ? (int)v["fr"].number () : -1;
		m.on = v["on"].number (); m.len = v["len"].number (); m.g = v["g"].number (1); m.l = v["l"].number (); m.c = v["c"].number ();
		for (size_t k = 0; k < 8 && k < v["env"].size (); k++) m.env[k] = v["env"][k].number ();
	}
	const auto& strings = j["strings"].arr;
	if (strings.size () != 6 || b->layers < 1 || b->envTimes.size () < 2 || b->envTimes.size () > 8) return nullptr;
	b->frets = 0;
	for (int s = 0; s < 6; s++) {
		b->open[s] = (int)strings[s]["open"].number ();
		for (const auto& layers : strings[s]["frets"].arr) {
			b->grid[s].emplace_back ();
			for (const auto& list : layers.arr) {
				b->grid[s].back ().emplace_back ();
				for (const auto& i : list.arr) if (i.num >= 0 && i.num < b->count) b->grid[s].back ().back ().push_back ((int)i.num);
			}
			b->grid[s].back ().resize (b->layers);
		}
		if (b->grid[s].empty ()) return nullptr;
		b->frets = std::max (b->frets, b->maxFret (s));
	}
	return b;
}

// Decode one recording into memory. Safe to call from several threads for different recordings.
inline bool loadSample (Bank& b, int i)
{
	Sample& m = b.samples[i];
	if (m.data.load ()) return true;
	std::string bytes;
	if (!readFile (b.dir / m.file, bytes)) return false;
	unsigned channels = 0, rate = 0; drflac_uint64 frames = 0;
	drflac_int16* pcm = drflac_open_memory_and_read_pcm_frames_s16 (bytes.data (), bytes.size (), &channels, &rate, &frames, nullptr);
	if (!pcm || !channels || frames < 2) { if (pcm) drflac_free (pcm, nullptr); return false; }
	m.pcm.resize ((size_t)frames + 1);
	for (drflac_uint64 k = 0; k < frames; k++) m.pcm[(size_t)k] = pcm[k * channels];
	m.pcm[(size_t)frames] = 0; // one more, so the last sample can be interpolated
	drflac_free (pcm, nullptr);
	m.frames = (int)frames;
	m.data.store (m.pcm.data (), std::memory_order_release);
	return true;
}

// Load order, as the page: a thin skeleton of the whole neck first, then the first position, then the rest.
inline std::vector<int> loadOrder (const Bank& b)
{
	std::vector<int> order; std::vector<char> seen (b.count, 0);
	auto add = [&] (int s, int f, int l, bool all) {
		const auto& t = b.takes (s, f, l);
		for (size_t k = 0; k < t.size () && (all || k < 1); k++) if (!seen[t[k]]) { seen[t[k]] = 1; order.push_back (t[k]); }
	};
	const int mid = b.layers >> 1;
	for (int f = 0; f <= b.frets; f += 3) for (int s = 0; s < 6; s++) add (s, f, mid, false);
	for (int f = 0; f <= b.frets; f++) for (int l = 0; l < b.layers; l++) for (int s = 0; s < 6; s++) add (s, f, l, true);
	for (int i = 0; i < b.count; i++) if (!seen[i]) order.push_back (i);
	return order;
}

// ------------------------------------------------------------------ room

inline void fft (std::vector<float>& re, std::vector<float>& im, bool inverse)
{
	const int n = (int)re.size ();
	for (int i = 1, j = 0; i < n; i++) {
		int bit = n >> 1;
		for (; j & bit; bit >>= 1) j ^= bit;
		j ^= bit;
		if (i < j) { std::swap (re[i], re[j]); std::swap (im[i], im[j]); }
	}
	for (int len = 2; len <= n; len <<= 1) {
		const double ang = 2 * PI / len * (inverse ? 1 : -1);
		const float wr = (float)std::cos (ang), wi = (float)std::sin (ang);
		for (int i = 0; i < n; i += len) {
			float cr = 1, ci = 0;
			for (int k = 0; k < len / 2; k++) {
				const int a = i + k, b = a + len / 2;
				const float xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
				re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
				const float t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
			}
		}
	}
	if (inverse) for (int i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

// Convolution with a long impulse response, in equal blocks. The answer comes one block late;
// the room's own silence before its first reflection is cut by that much, so nothing moves.
class Convolver {
public:
	void set (const std::vector<float>& ir, int block)
	{
		B = block; N = 2 * B; P = (int)((ir.size () + B - 1) / B);
		H.assign (P, {}); X.assign (P, {});
		std::vector<float> re (N), im (N);
		for (int p = 0; p < P; p++) {
			std::fill (re.begin (), re.end (), 0.f); std::fill (im.begin (), im.end (), 0.f);
			for (int i = 0; i < B && p * B + i < (int)ir.size (); i++) re[i] = ir[p * B + i];
			fft (re, im, false);
			H[p].re.assign (re.begin (), re.begin () + B + 1); H[p].im.assign (im.begin (), im.begin () + B + 1);
			X[p].re.assign (B + 1, 0.f); X[p].im.assign (B + 1, 0.f);
		}
		in.assign (N, 0.f); out.assign (B, 0.f); fill = 0; head = 0; quiet = 1 << 30;
	}
	void clear ()
	{
		for (auto& x : X) { std::fill (x.re.begin (), x.re.end (), 0.f); std::fill (x.im.begin (), x.im.end (), 0.f); }
		std::fill (in.begin (), in.end (), 0.f); std::fill (out.begin (), out.end (), 0.f); fill = 0; quiet = 1 << 30;
	}
	float tick (float x)
	{
		in[B + fill] = x;
		const float y = out[fill];
		if (++fill == B) step ();
		return y;
	}

private:
	struct Spec { std::vector<float> re, im; };
	int B = 0, N = 0, P = 0, fill = 0, head = 0, quiet = 0;
	std::vector<Spec> H, X;
	std::vector<float> in, out, re, im, ar, ai;

	void step ()
	{
		fill = 0;
		bool silent = true;
		for (int i = B; i < N; i++) if (in[i] != 0) { silent = false; break; }
		quiet = silent ? std::min (quiet + 1, 1 << 30) : 0;
		if (quiet > P + 1) { std::fill (out.begin (), out.end (), 0.f); std::copy (in.begin () + B, in.end (), in.begin ()); return; } // nothing left in the room
		re.assign (in.begin (), in.end ()); im.assign (N, 0.f);
		fft (re, im, false);
		head = (head + P - 1) % P;
		std::copy (re.begin (), re.begin () + B + 1, X[head].re.begin ()); std::copy (im.begin (), im.begin () + B + 1, X[head].im.begin ());
		ar.assign (B + 1, 0.f); ai.assign (B + 1, 0.f);
		for (int p = 0; p < P; p++) {
			const Spec& x = X[(head + p) % P]; const Spec& h = H[p];
			for (int k = 0; k <= B; k++) { ar[k] += x.re[k] * h.re[k] - x.im[k] * h.im[k]; ai[k] += x.re[k] * h.im[k] + x.im[k] * h.re[k]; }
		}
		for (int k = 0; k <= B; k++) { re[k] = ar[k]; im[k] = ai[k]; }
		for (int k = 1; k < B; k++) { re[N - k] = ar[k]; im[N - k] = -ai[k]; }
		fft (re, im, true);
		std::copy (re.begin () + B, re.end (), out.begin ());
		std::copy (in.begin () + B, in.end (), in.begin ());
	}
};

// A small wooden room, as makeRoom() in engine.js, scaled as a Web Audio convolver scales it.
inline void makeRoom (double sr, int cut, std::vector<float> ir[2])
{
	const int len = (int)std::floor (sr * 1.1);
	uint32_t seed = 20261113u;
	auto noise = [&] { seed = seed * 1664525u + 1013904223u; return seed / 2147483648.0 - 1; };
	const double scale = std::sqrt ((double)len) * 0.00125 * 44100 / sr;
	for (int ch = 0; ch < 2; ch++) {
		std::vector<double> d (len, 0.0);
		double lp = 0;
		const int pre = (int)std::floor (sr * 0.006);
		for (int i = pre; i < len; i++) {
			const double t = (i - pre) / sr, cutoff = 0.5 * std::exp (-t * 3.2) + 0.06;
			lp += cutoff * (noise () - lp);
			d[i] = lp * std::exp (-t / 0.15) * std::min (1.0, t / 0.012);
		}
		const double taps[6][2] = {{7, 0.5}, {11, -0.4}, {17, 0.34}, {23, -0.27}, {31, 0.2}, {38, 0.15}};
		for (const auto& tp : taps) d[(int)std::floor (sr * (tp[0] + ch * 1.7) / 1000)] += tp[1] * 0.5;
		double e = 0;
		for (double v : d) e += v * v;
		const double k = scale / std::sqrt (e);
		ir[ch].assign (len - cut, 0.f);
		for (int i = cut; i < len; i++) ir[ch][i - cut] = (float)(d[i] * k);
	}
}

// ------------------------------------------------------------------ the guitar

enum Art { kSustain, kPalm, kDead };
enum Legato { kHammer, kSlide, kLegatoOff };
enum Cycle { kEach, kRandom, kCycleOff };

struct Settings {
	double volume = 0.9, dynamics = 1.2, tune = 1, startTime = 0.008, release = 0.045;
	double doubleWidth = 0.8, doubleTime = 0.022, room = 0.22, resonance = 0.25, strumTime = 0.034, humanize = 1;
	double vibrato = 0, bend = 0; // cents
	int cycle = kEach, legato = kHammer;
	bool palm = false, letRing = false, dbl = false;
};

// What the guitar did, for a window to draw: plucks, releases, chords. Written by the audio thread,
// read by the window's thread; one writer, one reader, no locks. Old entries are overwritten.
struct Told {
	enum Kind : int8_t { kPluck, kRelease, kChord } kind = kPluck;
	int8_t s = 0, fret = 0, art = 0, pos = 1;      // art: kSustain, kPalm, kDead, or 10 + kHammer, kSlide, pull (12)
	int8_t frets[6] = {};                          // kChord: the shape, or all -2 for open strings
	float vel = 0;
};
struct ToldRing {
	static constexpr unsigned kSize = 512;
	Told items[kSize];
	std::atomic<unsigned> w {0}, r {0};
	void push (const Told& t) { const unsigned i = w.load (std::memory_order_relaxed); items[i % kSize] = t; w.store (i + 1, std::memory_order_release); }
	template <class F> void drain (F f)
	{
		unsigned i = r.load (std::memory_order_relaxed);
		const unsigned end = w.load (std::memory_order_acquire);
		if (end - i > kSize) i = end - kSize; // fell behind: skip what was overwritten
		for (; i != end; i++) f (items[i % kSize]);
		r.store (end, std::memory_order_relaxed);
	}
};

class Engine {
public:
	Settings p;
	ToldRing told;
	fing::Hand hand;
	bool hasChord = false;
	int chord[6] = {0, 0, 0, 0, 0, 0};

	void setSampleRate (double rate)
	{
		sr = rate;
		makeSafetyCurve ();
		const int block = sr < 44100 ? 128 : 256 << (int)std::floor (std::log2 (sr / 44100));
		std::vector<float> ir[2];
		makeRoom (sr, block, ir);
		conv[0].set (ir[0], block); conv[1].set (ir[1], block);
		resPole = std::exp (-2 * PI * 2200 / sr);
		for (auto& l : lines) l.assign (kLine, 0.f);
		tuneResonators ();
		bendNow = 0; lfoPhase = 0; volNow = p.volume; clock = 0;
		for (Voice& v : voices) v = Voice ();
		for (auto& pl : cur) for (int& c : pl) c = -1;
		for (auto& h : held) h = fing::Place ();
		for (int& c : onCount) c = 0;
		scratchL.clear ();
		const int most = 8192; // room for any block a host is likely to ask for; render() grows it if not
		scratchL.resize (most); scratchR.resize (most); wetBuf.resize (most); for (auto& b : strBuf) b.resize (most);
	}

	double now () const { return clock / sr; }
	const BankPtr& bank () const { return bk; }
	int frets () const { return bk ? bk->frets : 20; }
	bool keyed (int s) const { return onCount[s] > 0; } // a melody key is holding this string

	// Put another set of recordings under the same guitar. Notes still sounding keep their own recording.
	void useBank (const BankPtr& b)
	{
		allOff ();
		bk = b;
		std::fill (std::begin (cycles), std::end (cycles), (int16_t)-1);
		if (!bk) return;
		for (int s = 0; s < 6; s++) hand.maxFret[s] = bk->maxFret (s);
		hand.setPosition (hand.pos);
	}

	void setCapo (int capo)
	{
		hand.capo = std::max (0, std::min (9, capo));
		hand.setPosition (hand.pos);
		tuneResonators ();
	}

	// -------------------------------------------------------------- one string

	int layerFor (double vel) const { int l = 0; while (bk && l < (int)bk->splits.size () && vel > bk->splits[l]) l++; return l; }
	double velDb (double vel) const { return 20 * p.dynamics * std::log10 (clampd (vel, 1, 127) / 127); }

	bool pluck (int s, int fret, double vel, double when, int art = -1, int midi = -1)
	{
		if (!bk) return false;
		if (art < 0) art = p.palm ? kPalm : kSustain;
		if (midi < 0) midi = bk->open[s] + fret;
		vel = clampd (std::round (vel), 1, 127);
		bool sounded = false;
		for (int i = 0; i < (p.dbl ? 2 : 1); i++) {
			const double t = when + (i ? p.doubleTime * (0.5 + rng ()) : 0);
			const double v2 = i ? clampd (vel + rnd (7), 1, 127) : vel;
			const int layer = art == kDead ? std::max (std::min (1, bk->layers - 1), layerFor (v2)) : layerFor (v2);
			const int e = pickTake (s, fret, layer, i);
			if (e < 0) continue; // nothing for this string is in memory yet
			fade (cur[i][s], t, 0.004); // the pick lands on the string and stops it
			const Sample& m = bk->samples[e];
			const double offset = std::max (0.0, m.on - p.startTime);
			startVoice (i, s, e, fret, t, velDb (v2) + rnd (0.6 * std::min (1.0, p.humanize)), offset, offset > 0 ? 0.002 : 0.0005, art, v2, midi,
			            (art == kPalm ? 4 : 0) + (i ? 3 : 0));
			sounded = true;
		}
		if (sounded) tell (Told::kPluck, s, fret, art, vel);
		return sounded;
	}

	// Hammer-on, pull-off or slide: the string is already sounding and the left hand changes its pitch.
	bool legato (int s, int fret, double vel, double when, int kind = -1, int midi = -1)
	{
		if (!bk) return false;
		if (kind < 0) kind = p.legato;
		if (midi < 0) midi = bk->open[s] + fret;
		const Voice* lead = cur[0][s] >= 0 ? &voices[cur[0][s]] : nullptr;
		if (!lead || when >= lead->endAt || lead->art != kSustain) return pluck (s, fret, vel, when, -1, midi);
		const int from = lead->fret; const bool up = fret > from;
		const double slideTime = kind == kSlide ? clampd (0.05 * std::pow (std::abs (fret - from), 0.8) * (1.5 - vel / 127), 0.04, 0.5) : 0;
		const double at = when + slideTime;
		for (int i = 0; i < (p.dbl ? 2 : 1); i++) {
			if (cur[i][s] < 0) continue;
			Voice& old = voices[cur[i][s]];
			if (when >= old.endAt) continue;
			const int e = pickTake (s, fret, old.layer, i);
			if (e < 0) continue;
			const Sample& m = bk->samples[e];
			if (slideTime > 0) { old.bendFrom = when; old.bendTo = at; old.bendCents = (fret - old.fret) * 100; } // the finger travels
			const double carried = levelAt (old, at) + (slideTime > 0 ? -1.5 : up ? -2 : -5) + (vel - 64) / 64 * 3;
			const double asPlucked = velDb (vel);
			const double gainDb = clampd (carried - m.l - envAt (*bk, m, kSkipAttack), asPlucked - 14, asPlucked - 1);
			fade (cur[i][s], at, 0.006);
			startVoice (i, s, e, fret, at, gainDb, m.on + kSkipAttack, 0.008, kSustain, vel, midi, i ? 3 : 0);
		}
		hand.moveTo (fret);
		tell (Told::kPluck, s, fret, 10 + (slideTime > 0 ? kSlide : up ? kHammer : 2), vel);
		return true;
	}

	// Lift the finger (or damp the string) at a time.
	void release (int s, double when, double tau = -1)
	{
		bool any = false;
		for (int i = 0; i < 2; i++) {
			if (cur[i][s] < 0) continue;
			const Voice& v = voices[cur[i][s]];
			if (v.released || when >= v.endAt) continue;
			fade (cur[i][s], when, tau >= 0 ? tau : (v.fret == hand.capo ? p.release * 1.8 : p.release));
			any = true;
		}
		if (any) tell (Told::kRelease, s, 0, 0, 0);
	}
	void damp (double when) { for (int s = 0; s < 6; s++) release (s, when, 0.03); }

	// -------------------------------------------------------------- left hand: chords

	void setChord (const int* frets, double when)
	{
		hasChord = frets != nullptr;
		if (frets) std::copy (frets, frets + 6, chord);
		{ Told t; t.kind = Told::kChord; t.pos = (int8_t)hand.pos; for (int k = 0; k < 6; k++) t.frets[k] = (int8_t)(frets ? frets[k] : -2); told.push (t); }
		if (!p.letRing)
			for (int s = 0; s < 6; s++) {
				if (cur[0][s] < 0) continue;
				const Voice& v = voices[cur[0][s]];
				if (!v.released && v.fret != fretOf (s)) release (s, when);
			}
	}
	int fretOf (int s) const { return hasChord ? chord[s] : hand.capo; }

	bool pick (int s, double vel, double when, int art = -1)
	{
		const int fret = fretOf (s);
		if (fret < 0) return pluck (s, hand.capo, vel * 0.8, when, kDead);
		return pluck (s, fret, vel, when, art);
	}

	// Strum the shape. dir 1 = down (low strings first), -1 = up. art: -1 as set, or kPalm, kDead.
	void strum (int dir, double vel, double when, int art = -1, int from = 0)
	{
		int order[6], n = 0;
		for (int s = from; s <= 5; s++) if (art == kDead || fretOf (s) >= 0) order[n++] = s;
		if (dir < 0) { std::reverse (order, order + n); if (n > 4 && from == 0) n--; }
		if (!n) return;
		const double total = p.strumTime * (1.35 - 0.7 * vel / 127) * (art == kDead ? 0.6 : 1) * (n / 6.0);
		for (int i = 0; i < n; i++) {
			const int s = order[i];
			const double along = n > 1 ? (double)i / (n - 1) : 0;
			const double t = when + total * std::pow (along, 0.9) + std::fabs (rnd (0.0012 * p.humanize));
			const double v = vel * (1 - (dir < 0 ? 0.3 : 0.16) * along) * (dir < 0 ? 0.92 : 1) + rnd (5 * p.humanize);
			if (art == kDead) pluck (s, std::max (fretOf (s), hand.capo), v, t, kDead);
			else pick (s, v, t, art);
		}
	}

	// -------------------------------------------------------------- melody: notes by pitch

	bool noteOn (int midi, double vel, double when)
	{
		if (!bk || midi < 0 || midi > 127) return false;
		if (held[midi].ok ()) noteOff (midi, when);
		const int capo = hand.capo;
		fing::Place place; bool leg = false;
		int heldCount = 0, prevMidi = -1;
		for (int m = 0; m < 128; m++) if (held[m].ok ()) { heldCount++; prevMidi = m; }
		if (p.legato != kLegatoOff && !p.palm && heldCount == 1) {
			const fing::Place prev = held[prevMidi];
			const int fret = midi - bk->open[prev.s];
			const Voice* v = cur[0][prev.s] >= 0 ? &voices[cur[0][prev.s]] : nullptr;
			const int reach = p.legato == kSlide ? 12 : 4;
			if (v && v->midi == prevMidi && when < v->endAt && fret >= capo && fret <= bk->maxFret (prev.s) && fret != prev.fret && std::abs (fret - prev.fret) <= reach) {
				place.s = prev.s; place.fret = fret; leg = true;
			}
		}
		if (!place.ok ()) {
			bool busy[6], ringing[6];
			for (int s = 0; s < 6; s++) { busy[s] = onCount[s] > 0; ringing[s] = audible (cur[0][s], when); }
			place = hand.choose (midi, busy, ringing);
			if (!place.ok ()) return false;
		}
		held[midi] = place;
		if (onCount[place.s] < kStack) onString[place.s][onCount[place.s]++] = midi;
		if (leg) legato (place.s, place.fret, vel, when, -1, midi);
		else pluck (place.s, place.fret, vel, when, -1, midi);
		return true;
	}

	void noteOff (int midi, double when)
	{
		if (midi < 0 || midi > 127 || !held[midi].ok ()) return;
		const fing::Place place = held[midi];
		held[midi] = fing::Place ();
		int* list = onString[place.s]; int& n = onCount[place.s];
		for (int i = 0; i < n; i++) if (list[i] == midi) { std::copy (list + i + 1, list + n, list + i); n--; break; }
		const Voice* v = cur[0][place.s] >= 0 ? &voices[cur[0][place.s]] : nullptr;
		if (!v || v->midi != midi) return;
		if (n > 0 && p.legato != kLegatoOff && !p.palm) legato (place.s, held[list[n - 1]].fret, 70, when, -1, list[n - 1]); // a note still held under the one lifted
		else if (!p.letRing) release (place.s, when);
	}

	// Sustain pedal up: stop every string that has no key holding it.
	void ringOff (double when) { for (int s = 0; s < 6; s++) if (!onCount[s]) release (s, when); }

	void allOff ()
	{
		for (auto& h : held) h = fing::Place ();
		for (int& n : onCount) n = 0;
		damp (now ());
	}

	// -------------------------------------------------------------- sound

	// Add n samples to out0/out1 (out1 may be null: mono). Returns false if nothing sounded.
	bool render (float* out0, float* out1, int n)
	{
		if ((int)scratchL.size () < n) { scratchL.resize (n); scratchR.resize (n); wetBuf.resize (n); for (auto& b : strBuf) b.resize (n); }
		float* L = scratchL.data (); float* R = scratchR.data ();
		std::fill (L, L + n, 0.f); std::fill (R, R + n, 0.f);
		const bool dry = !bk || bk->dry;
		const bool useRes = !dry && p.resonance > 0, useRoom = !dry && p.room > 0;
		if (useRes) for (auto& b : strBuf) std::fill (b.begin (), b.begin () + n, 0.f);
		// where the strings sit: spread across the field, or two guitars left and right
		const double spread = bk ? bk->spread : 0;
		float panL[2][6], panR[2][6];
		for (int i = 0; i < 2; i++) for (int s = 0; s < 6; s++) {
			const double sp = (s - 2.5) / 2.5 * spread, side = p.dbl ? (i ? p.doubleWidth : -p.doubleWidth) : 0;
			const double x = (clampd (side + sp * (p.dbl ? 0.4 : 1), -1, 1) + 1) / 2;
			panL[i][s] = (float)std::cos (x * PI / 2); panR[i][s] = (float)std::sin (x * PI / 2);
		}
		bool sounded = false;
		for (int k = 0; k < n; k += kChunk) {
			const int len = std::min (kChunk, n - k);
			// bend and vibrato, shared by every voice
			bendNow += (p.bend - bendNow) * (1 - std::exp (-len / (0.008 * sr)));
			lfoPhase += 2 * PI * 5.4 * len / sr; if (lfoPhase > 2 * PI) lfoPhase -= 2 * PI;
			const double shared = bendNow + p.vibrato * std::sin (lfoPhase);
			const double sharedMul = shared == 0 ? 1 : std::pow (2.0, shared / 1200);
			const double t0 = clock + k;
			for (int vi = 0; vi < kVoices; vi++) {
				Voice& v = voices[vi];
				if (!v.on) continue;
				sounded = true;
				if (t0 + len <= v.startAt) continue;
				double step = v.rate * sharedMul;
				if (v.bendTo > v.bendFrom) step *= std::pow (2.0, v.bendCents * clampd ((t0 - v.bendFrom) / (v.bendTo - v.bendFrom), 0, 1) / 1200);
				const int16_t* x = v.x; const float gl = panL[v.player][v.s], gr = panR[v.player][v.s];
				float* sb = useRes ? strBuf[v.s].data () : nullptr;
				bool ended = false;
				for (int i = 0; i < len; i++) {
					const double t = t0 + i;
					if (t < v.startAt) continue;
					if (t >= v.stopAt || v.pos >= v.frames - 1) { ended = true; break; }
					if (t >= v.fadeAt) v.g *= v.fadeMul;
					else if (t < v.rampEnd) v.g = (float)(v.peak * (t - v.startAt) / (v.rampEnd - v.startAt));
					else if (v.decayAt >= 0 && t >= v.decayAt) v.g *= v.decayMul;
					else v.g = v.peak;
					const int ip = (int)v.pos; const float fr = (float)(v.pos - ip);
					float y = (x[ip] + (x[ip + 1] - x[ip]) * fr) * (1.f / 32768);
					v.pos += step;
					if (v.filtered) { // the palm on the strings
						const float o = v.b0 * y + v.b1 * v.x1 + v.b2 * v.x2 - v.a1 * v.y1 - v.a2 * v.y2;
						v.x2 = v.x1; v.x1 = y; v.y2 = v.y1; v.y1 = o; y = o;
					}
					y *= v.g;
					L[k + i] += y * gl; R[k + i] += y * gr;
					if (sb) sb[k + i] += y;
				}
				if (ended) endVoice (vi);
			}
		}
		// the six open strings answer what the others play
		if (useRes) {
			const float resGain = (float)(p.resonance * 0.02), fb = 0.972f; const double pole = resPole;
			for (int i = 0; i < n; i++) {
				float x[6], sum = 0;
				for (int c = 0; c < 6; c++) { x[c] = strBuf[c][i]; sum += x[c]; }
				double y = 0;
				for (int r = 0; r < 6; r++) {
					const double d = resDelay[r];
					if (d < 2) continue;
					double pos = lineW - d; if (pos < 0) pos += kLine;
					const int i0 = (int)pos; const double frac = pos - i0;
					const float a = lines[r][i0], b = lines[r][(i0 + 1) & (kLine - 1)];
					resState[r] += (1 - pole) * (a + (b - a) * frac - resState[r]);
					double v = sum - x[r] + fb * resState[r];
					if (v < 1e-18 && v > -1e-18) v = 0;
					lines[r][lineW] = (float)v;
					y += resState[r];
				}
				lineW = (lineW + 1) & (kLine - 1);
				wetBuf[i] = (float)y * resGain;
			}
		}
		// room: the strings as placed, sent through a short wooden room
		if (useRoom) {
			const float send = (float)p.room;
			for (int i = 0; i < n; i++) {
				const float wl = conv[0].tick (L[i] * send), wr = conv[1].tick (R[i] * send);
				if (useRes) { L[i] += wetBuf[i]; R[i] += wetBuf[i]; }
				L[i] += wl; R[i] += wr;
				if (wl != 0 || wr != 0) sounded = true;
			}
			roomUsed = true;
		} else {
			if (roomUsed) { conv[0].clear (); conv[1].clear (); roomUsed = false; }
			if (useRes) for (int i = 0; i < n; i++) { L[i] += wetBuf[i]; R[i] += wetBuf[i]; }
		}
		// volume, gliding so that a moving slider does not click; then, as on the page, the
		// acoustic guitars go through the safety stage (a dry bank leaves exactly as recorded)
		const double v0 = volNow, v1 = p.volume;
		for (int i = 0; i < n; i++) {
			const float g = (float)(v0 + (v1 - v0) * (i + 1) / n);
			float l = L[i] * g, r = R[i] * g;
			if (!dry) { l = safety (l); r = safety (r); }
			if (out1) { out0[i] += l; out1[i] += r; }
			else out0[i] += 0.5f * (l + r);
		}
		volNow = v1;
		clock += n;
		if (useRes && sounded) ringTail = (int)(sr * 4);
		else if (useRes && ringTail > 0) { ringTail -= n; sounded = true; }
		return sounded;
	}

	// The page's safety stage: a gain of 0.5 into a WaveShaperNode whose 2049-point curve
	// spans -2..2, linear up to 0.6 and soft above it. Interpolated as the Web Audio spec says.
	float safety (float x) const
	{
		const float in = x * 0.5f;
		const double v = 0.5 * ((double)in + 1) * (kCurve - 1);
		if (v < 0) return safetyCurve[0];
		if (v >= kCurve - 1) return safetyCurve[kCurve - 1];
		const int k = (int)v; const double f = v - k;
		return (float)((1 - f) * safetyCurve[k] + f * safetyCurve[k + 1]);
	}

private:
	static constexpr int kCurve = 2049;
	float safetyCurve[kCurve] = {};
	void makeSafetyCurve ()
	{
		for (int i = 0; i < kCurve; i++) {
			const double x = ((double)i / 1024 - 1) * 2, a = std::fabs (x);
			const double y = a < 0.6 ? a : 0.6 + 0.4 * std::tanh ((a - 0.6) / 0.4);
			safetyCurve[i] = (float)(x < 0 ? -y : x > 0 ? y : 0);
		}
	}
	static constexpr int kVoices = 48, kChunk = 16, kLine = 8192, kStack = 16;
	static constexpr double kSkipAttack = 0.055; // a hammered or pulled note starts this far after the pluck
	// Two guitars, each this much quieter than one: doubling widens the sound without making it louder.
	static constexpr double kDoubleDb = -3;

	struct Voice {
		bool on = false, released = false, filtered = false;
		BankPtr bank; const int16_t* x = nullptr; int frames = 0, sample = -1;
		int s = 0, player = 0, fret = 0, midi = 0, art = kSustain, layer = 0;
		double pos = 0, rate = 1, baseRate = 1;      // in samples of the recording per sample of output
		double startAt = 0, rampEnd = 0, decayAt = -1, fadeAt = 1e300, stopAt = 1e300; // in samples of the engine's clock
		double bendFrom = 0, bendTo = 0, bendCents = 0;
		float peak = 0, g = 0, decayMul = 1, fadeMul = 1;
		float b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0, x1 = 0, x2 = 0, y1 = 0, y2 = 0;
		double gainDb = 0, pluckAt = 0, endAt = 0;   // in seconds
	};

	double sr = 48000, clock = 0;
	BankPtr bk;
	Voice voices[kVoices];
	int cur[2][6] = {{-1, -1, -1, -1, -1, -1}, {-1, -1, -1, -1, -1, -1}}; // the voice each string of each guitar is sounding
	fing::Place held[128];
	int onString[6][kStack] = {}, onCount[6] = {0, 0, 0, 0, 0, 0};
	int16_t cycles[5400];
	uint32_t rngState = 0x2545F491u;
	std::vector<float> scratchL, scratchR, strBuf[6], lines[6], wetBuf;
	double resState[6] = {}, resDelay[6] = {}, resPole = 0.75, bendNow = 0, lfoPhase = 0, volNow = 0.9;
	int lineW = 0, ringTail = 0;
	bool roomUsed = false;
	Convolver conv[2];

	void tell (Told::Kind kind, int s, int fret, int art, double vel)
	{
		Told t; t.kind = kind; t.s = (int8_t)s; t.fret = (int8_t)fret; t.art = (int8_t)art; t.vel = (float)vel; t.pos = (int8_t)hand.pos;
		told.push (t);
	}
	double rng () { rngState ^= rngState << 13; rngState ^= rngState >> 17; rngState ^= rngState << 5; return rngState / 4294967296.0; }
	double rnd (double a) { return (rng () * 2 - 1) * a; }

	void tuneResonators ()
	{
		const double inFilter = resPole / (1 - resPole); // samples of delay the damping adds to the loop
		for (int s = 0; s < 6; s++) {
			const int open = bk ? bk->open[s] : fing::TUNING[s];
			resDelay[s] = std::min ((double)kLine - 4, sr / (440 * std::pow (2.0, (open + hand.capo - 69) / 12.0)) - inFilter);
		}
	}

	static double envAt (const Bank& b, const Sample& m, double t)
	{
		const auto& T = b.envTimes; const double* E = m.env; const int n = (int)T.size () - 1;
		if (t <= T[0]) return E[0];
		for (int i = 1; i <= n; i++) if (t <= T[i]) return E[i - 1] + (E[i] - E[i - 1]) * (t - T[i - 1]) / (T[i] - T[i - 1]);
		return E[n] + (E[n] - E[n - 1]) / (T[n] - T[n - 1]) * (t - T[n]);
	}
	double levelAt (const Voice& v, double t) const
	{
		const Sample& m = v.bank->samples[v.sample];
		return m.l + v.gainDb + envAt (*v.bank, m, std::max (0.0, (t - v.pluckAt) * v.baseRate));
	}
	bool audible (int vi, double t) const
	{
		if (vi < 0) return false;
		const Voice& v = voices[vi];
		if (!v.on || v.released || t >= v.endAt) return false;
		return v.art == kSustain ? levelAt (v, t) > -45 : t - v.pluckAt < 0.2;
	}

	// Which recording plays a note. A place with several takes cycles through them; a place with one
	// recording of its own borrows its two fret neighbours, re-pitched; the second guitar never plays
	// the recording the first one plays.
	int pickTake (int s, int fret, int layer, int player)
	{
		const Bank& b = *bk;
		const std::vector<int>* found = &b.takes (s, fret, layer);
		for (int k = 1; k < b.layers && found->empty (); k++) {
			found = &b.takes (s, fret, layer + k);
			if (found->empty ()) found = &b.takes (s, fret, layer - k);
		}
		int members[12], n = 0;
		for (int i : *found) if (n < 8) members[n++] = i;
		if (n == 1 && fret > 0 && p.cycle != kCycleOff && b.own (members[0], s, fret)) {
			for (int f : {fret + 1, fret - 1}) {
				if (f <= 0) continue;
				for (int e : b.takes (s, f, layer)) if (b.own (e, s, f)) { members[n++] = e; break; }
			}
		}
		int i = 0;
		if (n > 1) {
			const int key = s * 1000 + fret * 8 + layer;
			if (player == 0) {
				const int c = p.cycle == kCycleOff ? 0
					: p.cycle == kRandom ? (cycles[key] < 0 ? 0 : cycles[key]) + 1 + (int)std::floor (rng () * (n - 1))
					: cycles[key] + 1;
				cycles[key] = (int16_t)(c % n);
			}
			i = ((cycles[key] < 0 ? 0 : cycles[key]) + player) % n;
		}
		int want = n ? members[i] : -1;
		if (player == 1 && n == 1) { // no second take here: another layer, or failing that the next fret
			const int first = members[0];
			for (int k = 1; k < b.layers && want == first; k++) {
				const auto& up = b.takes (s, fret, layer + k); const auto& down = b.takes (s, fret, layer - k);
				want = !up.empty () ? up[0] : !down.empty () ? down[0] : first;
			}
			if (want == first) { const auto& next = b.takes (s, fret + 1, layer); want = !next.empty () ? next[0] : first; }
		}
		if (want >= 0 && b.ready (want)) return want;
		return b.nearest (s, fret, layer);
	}

	void startVoice (int player, int s, int e, int fret, double when, double gainDb, double offset, double fadeIn, int art, double vel, int midi, double cents)
	{
		const Sample& m = bk->samples[e];
		// a free voice, or the one that ends soonest
		int vi = 0;
		for (int i = 0; i < kVoices; i++) { if (!voices[i].on) { vi = i; break; } if (voices[i].endAt < voices[vi].endAt) vi = i; }
		if (voices[vi].on) endVoice (vi);
		Voice& v = voices[vi];
		v = Voice ();
		const double detune = (bk->open[s] + fret - m.n) * 100 - m.c * p.tune + cents + rnd (1.5 * std::min (1.0, p.humanize));
		const double rate = std::pow (2.0, detune / 1200);
		const double f0 = 440 * std::pow (2.0, (bk->open[s] + fret - 69) / 12.0);
		const double gain = m.g * lin (bk->headroom + gainDb + (p.dbl ? kDoubleDb : 0));
		double peak = gain, decay = 0, cutoff = 0;
		if (art == kPalm) { cutoff = clampd (std::max (f0 * 2.5, 300 + std::pow (vel / 127, 1.3) * 2400), 200, 6000); peak = gain * 1.5; decay = 0.045 + 0.17 * vel / 127; }
		else if (art == kDead) { cutoff = 1700; peak = gain * 1.4; decay = 0.02; }
		if (cutoff > 0) { // a low-pass as Web Audio's, its Q given in dB
			const double w = 2 * PI * std::min (cutoff, 0.45 * sr) / sr, alpha = std::sin (w) / (2 * std::pow (10.0, 0.5 / 20)), cw = std::cos (w), a0 = 1 + alpha;
			v.b0 = (float)((1 - cw) / 2 / a0); v.b1 = (float)((1 - cw) / a0); v.b2 = v.b0; v.a1 = (float)(-2 * cw / a0); v.a2 = (float)((1 - alpha) / a0);
			v.filtered = true;
		}
		v.on = true; v.bank = bk; v.sample = e; v.x = m.data.load (std::memory_order_acquire); v.frames = m.frames;
		v.s = s; v.player = player; v.fret = fret; v.midi = midi; v.art = art; v.layer = m.layer;
		v.baseRate = rate; v.rate = rate * bk->srcRate / sr; v.pos = offset * bk->srcRate;
		v.startAt = when * sr; v.rampEnd = (when + fadeIn) * sr; v.peak = (float)peak;
		if (decay > 0) { v.decayAt = (when + fadeIn + 0.012) * sr; v.decayMul = (float)std::exp (-1 / (decay * sr)); }
		const double length = (m.frames / bk->srcRate - offset) / rate;
		v.gainDb = gainDb; v.pluckAt = when - (offset - m.on) / rate;
		v.endAt = decay > 0 ? when + decay * 9 : when + length;
		if (decay > 0) v.stopAt = v.endAt * sr;
		cur[player][s] = vi;
	}

	// Stop a voice at a time, fading with time constant tau.
	void fade (int vi, double when, double tau)
	{
		if (vi < 0) return;
		Voice& v = voices[vi];
		if (!v.on || when >= v.endAt) return;
		const double at = when * sr;
		if (v.released) { v.fadeAt = std::min (v.fadeAt, at); v.fadeMul = std::min (v.fadeMul, (float)std::exp (-1 / (tau * sr))); }
		else { v.fadeAt = at; v.fadeMul = (float)std::exp (-1 / (tau * sr)); }
		v.endAt = std::min (v.endAt, when + tau * 9);
		v.stopAt = v.endAt * sr;
		v.released = true;
	}

	void endVoice (int vi)
	{
		Voice& v = voices[vi];
		if (cur[v.player][v.s] == vi) cur[v.player][v.s] = -1;
		v.on = false; v.bank.reset (); v.x = nullptr;
	}
};

} // namespace guitar
