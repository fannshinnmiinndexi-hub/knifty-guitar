// Where the left hand goes. js/fingering.js, ported line by line: the same notes in give the
// same strings and frets out (test/port_test.* compares the two).
#pragma once
#include <algorithm>
#include <array>
#include <cmath>
#include <cstring>
#include <limits>
#include <string>
#include <vector>

namespace fing {

static const int TUNING[6] = {40, 45, 50, 55, 59, 64}; // E2 A2 D3 G3 B3 E4
static const char* const NOTE_NAMES[12] = {"C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"};
inline int mod12 (int n) { return ((n % 12) + 12) % 12; }
typedef std::array<int, 6> Shape; // frets for strings 6 to 1, -1 for a string left out

// ------------------------------------------------------------------ single notes

struct Place { int s = -1, fret = 0; bool ok () const { return s >= 0; } };

struct Hand {
	int maxFret[6] = {20, 20, 20, 20, 20, 20};
	int span = 5, capo = 0, pos = 1, last = 2;
	bool openFirst = false;

	double cost (const Place& p, const bool* held, const bool* ringing) const
	{
		const int r = p.fret - capo, top = pos + span - 1;
		double c;
		if (r == 0) c = openFirst ? -50 : pos <= 2 ? -0.2 : 2.5;
		else {
			const int reach = r < pos ? pos - r : r > top ? r - top : 0;
			c = reach * 3 + (reach ? 1 : 0) + r * 0.02;
		}
		if (held && held[p.s]) c += 20;
		else if (ringing && ringing[p.s]) c += 0.4;
		c += std::abs (p.s - last) * 0.12;
		return c;
	}

	Place choose (int midi, const bool* held = nullptr, const bool* ringing = nullptr)
	{
		Place best; double bestCost = std::numeric_limits<double>::infinity ();
		for (int s = 0; s < 6; s++) {
			const int fret = midi - TUNING[s];
			if (fret < capo || fret > maxFret[s]) continue;
			const Place p {s, fret};
			const double c = cost (p, held, ringing);
			if (c < bestCost) { bestCost = c; best = p; }
		}
		if (!best.ok ()) return best;
		moveTo (best.fret);
		last = best.s;
		return best;
	}

	void moveTo (int fret)
	{
		const int r = fret - capo;
		if (r <= 0) return;
		const int top = pos + span - 1;
		if (r < pos) pos = r;
		else if (r > top) pos = r - span + 1;
	}

	void setPosition (int p)
	{
		const int lastFret = *std::max_element (maxFret, maxFret + 6);
		pos = std::max (1, std::min (lastFret - capo - span + 1, p));
	}
};

// ------------------------------------------------------------------ chords a guitarist knows by heart

static const int X = -99;
struct Quality { const char* key; const char* name; std::vector<int> tones; };
static const std::vector<Quality>& qualities ()
{
	// in the order JS walks the object: the keys that are whole numbers first, ascending, then the rest as written
	static const std::vector<Quality> q = {
		{"6", "6", {0, 4, 7, 9}}, {"7", "7", {0, 4, 7, 10}}, {"9", "9", {0, 4, 7, 10, 2}},
		{"maj", "", {0, 4, 7}}, {"min", "m", {0, 3, 7}}, {"maj7", "maj7", {0, 4, 7, 11}}, {"m7", "m7", {0, 3, 7, 10}},
		{"dim", "°", {0, 3, 6}}, {"dim7", "°7", {0, 3, 6, 9}}, {"m7b5", "ø7", {0, 3, 6, 10}}, {"aug", "+", {0, 4, 8}},
		{"sus4", "sus4", {0, 5, 7}}, {"sus2", "sus2", {0, 2, 7}}, {"m6", "m6", {0, 3, 7, 9}},
	};
	return q;
}

struct Form { const char* q; int f[6]; };
struct ShapeSet { int rootString; std::vector<Form> forms; };
static const std::vector<ShapeSet>& shapes ()
{
	static const std::vector<ShapeSet> s = {
		{0, {{"maj", {0, 2, 2, 1, 0, 0}}, {"min", {0, 2, 2, 0, 0, 0}}, {"7", {0, 2, 0, 1, 0, 0}}, {"maj7", {0, 2, 1, 1, 0, 0}},
		     {"m7", {0, 2, 0, 0, 0, 0}}, {"sus4", {0, 2, 2, 2, 0, 0}}, {"6", {0, 2, 2, 1, 2, 0}}, {"m6", {0, 2, 2, 0, 2, 0}},
		     {"aug", {0, X, 2, 1, 1, X}}, {"dim", {0, 1, 2, 0, X, X}}, {"dim7", {0, 1, 2, 0, 2, 0}}, {"m7b5", {0, X, 0, 0, -1, X}},
		     {"9", {0, 2, 0, 1, 0, 2}}}},
		{1, {{"maj", {X, 0, 2, 2, 2, 0}}, {"min", {X, 0, 2, 2, 1, 0}}, {"7", {X, 0, 2, 0, 2, 0}}, {"maj7", {X, 0, 2, 1, 2, 0}},
		     {"m7", {X, 0, 2, 0, 1, 0}}, {"sus4", {X, 0, 2, 2, 3, 0}}, {"sus2", {X, 0, 2, 2, 0, 0}}, {"6", {X, 0, 2, 2, 2, 2}},
		     {"m6", {X, 0, 2, 2, 1, 2}}, {"aug", {X, 0, 3, 2, 2, X}}, {"dim", {X, 0, 1, 2, 1, X}}, {"dim7", {X, 0, 1, -1, 1, X}},
		     {"m7b5", {X, 0, 1, 0, 1, X}}, {"9", {X, 0, -1, 0, 0, 0}}}},
		{2, {{"maj", {X, X, 0, 2, 3, 2}}, {"min", {X, X, 0, 2, 3, 1}}, {"7", {X, X, 0, 2, 1, 2}}, {"maj7", {X, X, 0, 2, 2, 2}},
		     {"m7", {X, X, 0, 2, 1, 1}}, {"sus4", {X, X, 0, 2, 3, 3}}, {"sus2", {X, X, 0, 2, 3, 0}}, {"6", {X, X, 0, 2, 0, 2}},
		     {"aug", {X, X, 0, 3, 3, 2}}, {"dim", {X, X, 0, 1, 3, 1}}, {"dim7", {X, X, 0, 1, 0, 1}}, {"m7b5", {X, X, 0, 1, 1, 1}}}},
		{2, {{"dim", {X, X, 0, -2, -3, -2}}}},
	};
	return s;
}
struct OpenChord { int root; const char* q; int f[6]; };
static const OpenChord OPEN[] = {
	{0, "maj", {X, 3, 2, 0, 1, 0}}, {0, "7", {X, 3, 2, 3, 1, 0}}, {0, "maj7", {X, 3, 2, 0, 0, 0}},
	{0, "6", {X, 3, 2, 2, 1, 0}}, {0, "sus4", {X, 3, 3, 0, 1, 1}}, {0, "9", {X, 3, 2, 3, 3, 0}},
	{7, "maj", {3, 2, 0, 0, 0, 3}}, {7, "7", {3, 2, 0, 0, 0, 1}}, {7, "maj7", {3, 2, 0, 0, 0, 2}},
	{7, "6", {3, 2, 0, 0, 0, 0}}, {7, "sus4", {3, 3, 0, 0, 1, 3}},
	{5, "maj7", {X, X, 3, 2, 1, 0}}, {11, "7", {X, 2, 1, 2, 0, 2}}, {4, "aug", {0, 3, 2, 1, 1, 0}},
};

// The shape for a chord. With a capo the shape is chosen as the player would, relative to the capo.
inline bool voicing (int rootPc, const char* quality, int capo, int maxFret, Shape& out)
{
	const int rel = mod12 (rootPc - capo);
	int shape[6]; bool have = false;
	for (const OpenChord& o : OPEN) if (o.root == rel && !std::strcmp (o.q, quality)) { std::memcpy (shape, o.f, sizeof shape); have = true; break; }
	const int tops[2] = {std::min (maxFret, 15), maxFret};
	for (int top : tops) {
		if (have) break;
		int bestLow = 1 << 30, bestCount = 0;
		for (const ShapeSet& set : shapes ()) {
			const Form* form = nullptr;
			for (const Form& f : set.forms) if (!std::strcmp (f.q, quality)) { form = &f; break; }
			if (!form) continue;
			const int b0 = mod12 (rel - TUNING[set.rootString]);
			for (int barre : {b0, b0 + 12}) {
				int frets[6], used = 0, low = 99; bool bad = false;
				for (int i = 0; i < 6; i++) {
					frets[i] = form->f[i] == X ? X : form->f[i] + barre;
					if (frets[i] == X) continue;
					used++;
					if (frets[i] < 0 || frets[i] + capo > top) bad = true;
					if (frets[i] > 0) low = std::min (low, frets[i]);
				}
				if (bad) continue;
				if (low < bestLow || (low == bestLow && used > bestCount)) { bestLow = low; bestCount = used; std::memcpy (shape, frets, sizeof shape); have = true; }
			}
		}
	}
	if (!have) return false;
	for (int i = 0; i < 6; i++) out[i] = shape[i] == X ? -1 : shape[i] + capo;
	return true;
}

// ------------------------------------------------------------------ any chord

struct Kind { const char* name; std::vector<int> tones; };
static const std::vector<Kind>& kinds ()
{
	static const std::vector<Kind> k = {
		{"", {0, 4, 7}}, {"m", {0, 3, 7}}, {"5", {0, 7}}, {"sus4", {0, 5, 7}}, {"sus2", {0, 2, 7}}, {"°", {0, 3, 6}}, {"+", {0, 4, 8}},
		{"7", {0, 4, 7, 10}}, {"maj7", {0, 4, 7, 11}}, {"m7", {0, 3, 7, 10}}, {"6", {0, 4, 7, 9}}, {"m6", {0, 3, 7, 9}},
		{"°7", {0, 3, 6, 9}}, {"ø7", {0, 3, 6, 10}}, {"m(maj7)", {0, 3, 7, 11}}, {"7sus4", {0, 5, 7, 10}},
		{"add9", {0, 2, 4, 7}}, {"m(add9)", {0, 2, 3, 7}}, {"7b5", {0, 4, 6, 10}}, {"7#5", {0, 4, 8, 10}}, {"maj7#5", {0, 4, 8, 11}},
		{"9", {0, 2, 4, 7, 10}}, {"maj9", {0, 2, 4, 7, 11}}, {"m9", {0, 2, 3, 7, 10}}, {"6/9", {0, 2, 4, 7, 9}}, {"m6/9", {0, 2, 3, 7, 9}},
		{"7b9", {0, 1, 4, 7, 10}}, {"7#9", {0, 3, 4, 7, 10}}, {"9sus4", {0, 2, 5, 7, 10}}, {"7#11", {0, 4, 6, 7, 10}}, {"maj7#11", {0, 4, 6, 7, 11}},
		{"7b13", {0, 4, 7, 8, 10}}, {"13", {0, 4, 7, 9, 10}}, {"m11", {0, 3, 5, 7, 10}},
		{"11", {0, 2, 4, 5, 7, 10}}, {"m11", {0, 2, 3, 5, 7, 10}}, {"13", {0, 2, 4, 7, 9, 10}}, {"maj13", {0, 2, 4, 7, 9, 11}}, {"m13", {0, 2, 3, 7, 9, 10}},
	};
	return k;
}

struct Identity { int root = 0, bass = 0; const char* kind = nullptr; }; // kind null: no name for it

// The pitch classes of a chord, in the order they were first given (a JS Set keeps that order).
struct PcSet {
	int list[12]; int n = 0;
	bool has (int pc) const { for (int i = 0; i < n; i++) if (list[i] == pc) return true; return false; }
	void add (int pc) { pc = mod12 (pc); if (!has (pc)) list[n++] = pc; }
};

static unsigned maskOf (const std::vector<int>& tones, int skip = -1)
{
	unsigned m = 0;
	for (int t : tones) if (t != skip) m |= 1u << t;
	return m;
}

// Name a set of pitch classes: the root is the note that gives the plainest name, and a chord
// may be heard without its fifth.
inline Identity identify (const PcSet& set, int bass)
{
	Identity best; double bestCost = std::numeric_limits<double>::infinity (); bool found = false;
	const auto& K = kinds ();
	for (int r = 0; r < set.n; r++) {
		const int root = set.list[r];
		unsigned have = 0;
		for (int i = 0; i < set.n; i++) have |= 1u << mod12 (set.list[i] - root);
		for (size_t i = 0; i < K.size (); i++) {
			const auto& tones = K[i].tones;
			const bool third = std::find (tones.begin (), tones.end (), 3) != tones.end () || std::find (tones.begin (), tones.end (), 4) != tones.end ();
			const int fits = have == maskOf (tones) ? 0 : third && have == maskOf (tones, 7) ? 6 : -1;
			if (fits < 0) continue;
			const double cost = fits + i * 0.1 + (root == bass ? 0 : 3);
			if (cost < bestCost) { bestCost = cost; best.root = root; best.kind = K[i].name; found = true; }
		}
	}
	best.bass = bass;
	if (!found) { best.root = bass; best.kind = nullptr; }
	return best;
}

inline int fingersFor (const int* f)
{
	int low = 1 << 30; bool open = false, any = false;
	for (int s = 0; s < 6; s++) { if (f[s] > 0) { low = std::min (low, f[s]); any = true; } if (f[s] == 0) open = true; }
	if (!any) return 0;
	int n = open ? 0 : 1;
	for (int s = 0; s < 6; s++) {
		if (f[s] <= 0 || (!open && f[s] == low)) continue;
		int end = s;
		while (end + 1 < 6 && f[end + 1] == f[s]) end++;
		bool clear = true;
		for (int k = end + 1; k < 6; k++) if (!(f[k] < 0 || f[k] >= f[s])) clear = false;
		n += clear ? 1 : end - s + 1;
		s = end;
	}
	return n;
}

// Find a shape for any set of notes: every way of placing chord tones on the six strings within
// four frets (open strings allowed) is tried, and the easiest full one wins.
inline bool solve (const PcSet& set, int bass, int root, int capo, int maxFret, Shape& out)
{
	const double INF = std::numeric_limits<double>::infinity ();
	const int last = maxFret - capo;
	int open[6];
	for (int s = 0; s < 6; s++) open[s] = mod12 (TUNING[s] + capo);
	auto missing = [&] (int pc) -> double {
		const int iv = mod12 (pc - root);
		return iv == 0 || pc == bass ? INF : iv == 7 ? 2 : (iv == 3 || iv == 4 || iv == 10 || iv == 11) ? 40 : 14;
	};
	int f[6] = {0, 0, 0, 0, 0, 0};
	auto cost = [&] () -> double {
		int sounding[6], n = 0;
		for (int s = 0; s < 6; s++) if (f[s] >= 0) sounding[n++] = s;
		if (n < std::min (3, set.n)) return INF;
		const int first = sounding[0], top = sounding[n - 1];
		if (mod12 (open[first] + f[first]) != bass) return INF;
		const int inner = top - first + 1 - n;
		if (inner > 1) return INF;
		double c = 0;
		for (int i = 0; i < set.n; i++) {
			bool have = false;
			for (int k = 0; k < n; k++) if (mod12 (open[sounding[k]] + f[sounding[k]]) == set.list[i]) have = true;
			if (!have) c += missing (set.list[i]);
		}
		if (c == INF) return c;
		const int fingers = fingersFor (f);
		if (fingers > 4) return INF;
		int opens = 0, low = 1 << 30, high = 0; bool anyFretted = false;
		for (int s = 0; s < 6; s++) { if (f[s] == 0) opens++; if (f[s] > 0) { anyFretted = true; low = std::min (low, f[s]); high = std::max (high, f[s]); } }
		if (!anyFretted) low = 0;
		const int span = anyFretted ? high - low : 0;
		int pitch[6];
		for (int k = 0; k < n; k++) pitch[k] = TUNING[sounding[k]] + capo + f[sounding[k]];
		for (int i = 0; i < n; i++)
			for (int j = i + 1; j < n; j++) {
				const int d = std::abs (pitch[j] - pitch[i]), lo = std::min (pitch[i], pitch[j]);
				if (d == 0) c += 4;
				else if (d <= 2 && j == i + 1 && std::max (pitch[i], pitch[j]) < 55 && (i > 0 || bass == root)) c += 12;
				else if (d > 1 && d % 12 == 1 && mod12 (lo) != root) c += 6;
			}
		return c + 1.2 * low + 0.8 * span + 1.2 * fingers + (span == 3 && fingers == 4 ? 2 : 0) + 12 * inner + 3 * first + 3 * (5 - top)
		       + (low > 4 ? 4 * opens : low > 2 ? 0 : -0.6 * opens);
	};
	int best[6]; double bestCost = INF; bool found = false;
	for (int p = 1; p <= std::min (12, std::max (1, last - 3)); p++) {
		int options[6][6], count[6];
		for (int s = 0; s < 6; s++) {
			count[s] = 0;
			options[s][count[s]++] = -1;
			if (set.has (open[s])) options[s][count[s]++] = 0;
			for (int r = p; r <= std::min (p + 3, last); r++) if (set.has (mod12 (open[s] + r))) options[s][count[s]++] = r;
		}
		int idx[6] = {0, 0, 0, 0, 0, 0};
		for (;;) { // every combination, the last string turning fastest, as the JS recursion does
			for (int s = 0; s < 6; s++) f[s] = options[s][idx[s]];
			const double c = cost ();
			if (c < bestCost) { bestCost = c; std::memcpy (best, f, sizeof best); found = true; }
			int s = 5;
			while (s >= 0 && ++idx[s] == count[s]) idx[s--] = 0;
			if (s < 0) break;
		}
	}
	if (!found) return false;
	for (int s = 0; s < 6; s++) out[s] = best[s] < 0 ? -1 : best[s] + capo;
	return true;
}

struct Chord { Shape frets; Identity id; PcSet pcs; };

// A shape for any chord, given as pitch classes and the bass note.
inline bool fingerChord (const int* pcs, int n, int bass, int capo, int maxFret, Chord& out)
{
	PcSet set;
	for (int i = 0; i < n; i++) set.add (pcs[i]);
	bass = mod12 (bass);
	set.add (bass);
	if (set.n < 2) return false;
	const Identity id = identify (set, bass);
	bool ok = false;
	if (id.root == bass && id.kind)
		for (const Quality& q : qualities ()) if (!std::strcmp (q.name, id.kind)) { ok = voicing (id.root, q.key, capo, maxFret, out.frets); break; }
	if (!ok) ok = solve (set, bass, id.root, capo, maxFret, out.frets);
	out.id = id; out.pcs = set;
	return ok;
}

} // namespace fing
