// Knifty Guitar as a VST3 instrument: the four sampled guitars of the page, on one MIDI track.
//
// Chords mode (the default) splits the keyboard at middle C (note 60; Cubase calls it C3).
// Below it, the notes held are the chord, any chord, and the lowest is the bass. From middle C up
// the keys strum it. Melody mode plays single notes, with hammer-ons and slides.
//
// The recordings are read by a helper thread; the audio thread only plays what is in memory.
//
#define NOMINMAX // keep windows.h from replacing std::min and std::max
// vstsinglecomponenteffect.h must come before any other SDK header
#include "public.sdk/source/vst/vstsinglecomponenteffect.h"
#include "public.sdk/source/main/pluginfactory.h"
#include "public.sdk/source/vst/vstparameters.h"
#include "pluginterfaces/base/ibstream.h"
#include "pluginterfaces/vst/ivstevents.h"
#include "pluginterfaces/vst/ivstmidicontrollers.h"
#include "pluginterfaces/vst/ivstparameterchanges.h"
#include "base/source/fstreamer.h"
#include "base/source/fobject.h"
#include "pluginterfaces/gui/iplugview.h"
#include "pluginterfaces/gui/iplugviewcontentscalesupport.h"

#include <atomic>
#include <chrono>
#include <cstdio>
#include <cstring>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include <windows.h>
#include <shlobj.h>
#include <shobjidl.h>
#include <fstream>

#include "guitar.h"
#include "webpanel.h"

using namespace Steinberg;
using namespace Steinberg::Vst;

namespace knifty {

enum {
	kGuitar, kPickup, kMode, kVolume, kCapo, kPosition, kOpenFirst, kLegato, kPalm, kLetRing, kDouble, kTakes,
	kStrumTime, kRoom, kResonance, kHumanize,
	kSaved,                       // the ones above are stored with the project
	kPedal = kSaved, kVibrato, kBend, // these three follow the MIDI: sustain pedal, mod wheel, pitch bend
	kNumParams
};
static constexpr double kVolumeMax = 1.4, kVolumeDef = 0.9, kStrumLo = 8, kStrumHi = 110, kStrumDef = 34, kRoomMax = 0.6, kRoomDef = 0.22, kResDef = 0.25;
static constexpr int kSplit = 60, kCapoMax = 9, kPosMax = 12;
static constexpr int32 kStateVersion = 1;
static const FUID kClassId (0x6B6E6966, 0x74794775, 0x69746172, 0x53747231);

static const char* const kGuitars[] = {"Steel", "Nylon", "Strat", "Emily"};
static const char* const kPickups[] = {"Bridge", "Bridge + middle", "Middle", "Middle + neck", "Neck"};
static const char* const kPickupIds[] = {"bridge", "bridge-middle", "middle", "middle-neck", "neck"};

static std::basic_string<TChar> wide (const std::string& s) { return std::basic_string<TChar> (s.begin (), s.end ()); }
static int pickOf (double norm, int count) { return std::min (count - 1, (int)std::floor (norm * count)); }

// The plugin's Contents/Resources folder.
static std::filesystem::path resources ()
{
	HMODULE mod = nullptr;
	wchar_t buf[2048];
	if (!GetModuleHandleExW (GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT, (LPCWSTR)&resources, &mod)) return {};
	const DWORD n = GetModuleFileNameW (mod, buf, 2048);
	if (!n || n >= 2048) return {};
	return std::filesystem::path (buf).parent_path ().parent_path () / "Resources";
}

class Editor;

// Where the banks are: beside the plugin, in its bundle (Contents/Resources/bank). A text file
// Contents/Resources/bank.path may name another folder instead.
static std::filesystem::path bankRoot ()
{
	HMODULE mod = nullptr;
	wchar_t buf[2048];
	if (!GetModuleHandleExW (GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT, (LPCWSTR)&bankRoot, &mod)) return {};
	const DWORD n = GetModuleFileNameW (mod, buf, 2048);
	if (!n || n >= 2048) return {};
	const std::filesystem::path res = std::filesystem::path (buf).parent_path ().parent_path () / "Resources";
	std::string named;
	if (guitar::readFile (res / "bank.path", named)) {
		while (!named.empty () && (named.back () == '\n' || named.back () == '\r' || named.back () == ' ')) named.pop_back ();
		if (!named.empty ()) return std::filesystem::u8path (named);
	}
	return res / "bank";
}

class Plugin : public SingleComponentEffect, public IMidiMapping {
public:
	static FUnknown* createInstance (void*) { return (IAudioProcessor*)new Plugin; }

	OBJ_METHODS (Plugin, SingleComponentEffect)
	DEFINE_INTERFACES
		DEF_INTERFACE (IMidiMapping)
	END_DEFINE_INTERFACES (SingleComponentEffect)
	REFCOUNT_METHODS (SingleComponentEffect)

	tresult PLUGIN_API initialize (FUnknown* context) SMTG_OVERRIDE
	{
		tresult r = SingleComponentEffect::initialize (context);
		if (r != kResultOk) return r;
		addAudioOutput (STR16 ("Out"), SpeakerArr::kStereo);
		addEventInput (STR16 ("Notes"), 16);

		auto list = [&] (const TChar* title, int id, std::initializer_list<const char*> names, int def) {
			auto* p = new StringListParameter (title, id, nullptr, ParameterInfo::kCanAutomate | ParameterInfo::kIsList);
			for (const char* n : names) p->appendString (wide (n).c_str ());
			const double v = names.size () > 1 ? (double)def / (names.size () - 1) : 0;
			p->getInfo ().defaultNormalizedValue = v; p->setNormalized (v);
			parameters.addParameter (p);
			norm[id] = v;
		};
		auto range = [&] (const TChar* title, int id, const TChar* units, double lo, double hi, double def, int steps, int precision) {
			auto* p = new RangeParameter (title, id, units, lo, hi, def, steps, ParameterInfo::kCanAutomate);
			p->setPrecision (precision);
			parameters.addParameter (p);
			norm[id] = (def - lo) / (hi - lo);
		};
		auto toggle = [&] (const TChar* title, int id, int32 flags = ParameterInfo::kCanAutomate) {
			parameters.addParameter (title, nullptr, 1, 0, flags, id);
			norm[id] = 0;
		};
		list (STR16 ("Guitar"), kGuitar, {"Steel", "Nylon", "Strat", "Emily"}, 2);
		list (STR16 ("Strat pickup"), kPickup, {"Bridge", "Bridge + middle", "Middle", "Middle + neck", "Neck"}, 4);
		list (STR16 ("Mode"), kMode, {"Chords", "Melody"}, 0);
		range (STR16 ("Volume"), kVolume, nullptr, 0, kVolumeMax, kVolumeDef, 0, 2);
		range (STR16 ("Capo"), kCapo, STR16 ("fret"), 0, kCapoMax, 0, kCapoMax, 0);
		range (STR16 ("Hand position"), kPosition, STR16 ("fret"), 1, kPosMax, 1, kPosMax - 1, 0);
		toggle (STR16 ("Open strings first"), kOpenFirst);
		list (STR16 ("Legato"), kLegato, {"Hammer-on", "Slide", "Off"}, 0);
		toggle (STR16 ("Palm mute"), kPalm);
		toggle (STR16 ("Let ring"), kLetRing);
		toggle (STR16 ("Double"), kDouble);
		list (STR16 ("Takes"), kTakes, {"Cycle", "Random", "One"}, 0);
		range (STR16 ("Strum time"), kStrumTime, STR16 ("ms"), kStrumLo, kStrumHi, kStrumDef, 0, 0);
		range (STR16 ("Room"), kRoom, nullptr, 0, kRoomMax, kRoomDef, 0, 2);
		range (STR16 ("Resonance"), kResonance, nullptr, 0, 1, kResDef, 0, 2);
		range (STR16 ("Humanize"), kHumanize, nullptr, 0, 1, 1, 0, 2);
		toggle (STR16 ("Sustain pedal"), kPedal);
		range (STR16 ("Vibrato"), kVibrato, nullptr, 0, 1, 0, 0, 2);
		range (STR16 ("Pitch bend"), kBend, nullptr, -1, 1, 0, 0, 2);

		root = bankRoot ();
		quit = false;
		worker = std::thread ([this] { work (); });
		return kResultOk;
	}

	tresult PLUGIN_API terminate () SMTG_OVERRIDE
	{
		quit = true;
		if (worker.joinable ()) worker.join ();
		eng.setSampleRate (48000); // lets go of every voice
		eng.useBank (nullptr);
		pending.reset ();
		made.clear ();
		return SingleComponentEffect::terminate ();
	}

	tresult PLUGIN_API setActive (TBool state) SMTG_OVERRIDE
	{
		if (state) {
			sampleRate = processSetup.sampleRate > 0 ? processSetup.sampleRate : 48000;
			eng.setSampleRate (sampleRate);
			for (double& z : zoneAt) z = -1;
			for (int& o : owner) o = -1;
			zoneDirty = false;
			applied = false;
		}
		return SingleComponentEffect::setActive (state);
	}

	tresult PLUGIN_API canProcessSampleSize (int32 size) SMTG_OVERRIDE { return size == kSample32 ? kResultTrue : kResultFalse; }

	// No input; mono or stereo out.
	tresult PLUGIN_API setBusArrangements (SpeakerArrangement* inputs, int32 numIns, SpeakerArrangement* outputs, int32 numOuts) SMTG_OVERRIDE
	{
		if (numIns != 0 || numOuts != 1) return kResultFalse;
		const int co = SpeakerArr::getChannelCount (outputs[0]);
		if (co < 1 || co > 2) return kResultFalse;
		if (auto* b = FCast<AudioBus> (audioOutputs.at (0))) b->setArrangement (outputs[0]);
		return kResultTrue;
	}

	// The pedal, the wheel and the bender reach the plugin as parameters.
	tresult PLUGIN_API getMidiControllerAssignment (int32 busIndex, int16, CtrlNumber cc, ParamID& id) SMTG_OVERRIDE
	{
		if (busIndex != 0) return kResultFalse;
		if (cc == kCtrlSustainOnOff) { id = kPedal; return kResultTrue; }
		if (cc == kCtrlModWheel) { id = kVibrato; return kResultTrue; }
		if (cc == kPitchBend) { id = kBend; return kResultTrue; }
		return kResultFalse;
	}

	tresult PLUGIN_API process (ProcessData& data) SMTG_OVERRIDE
	{
		if (IParameterChanges* pc = data.inputParameterChanges) {
			for (int32 i = 0; i < pc->getParameterCount (); i++) {
				IParamValueQueue* q = pc->getParameterData (i);
				const int32 n = q ? q->getPointCount () : 0;
				int32 offset; ParamValue v;
				if (n > 0 && q->getPoint (n - 1, offset, v) == kResultOk) {
					const ParamID id = q->getParameterId ();
					if (id < kNumParams) norm[id] = v;
				}
			}
		}

		// Take over the guitar the helper has read. In a mixdown, wait until every recording of it is in memory,
		// so the file never holds a note played by a neighbour's recording.
		if (data.processMode == kOffline) {
			rush = true;
			while (doneId.load () != wantedId () && !quit) std::this_thread::sleep_for (std::chrono::milliseconds (1));
			rush = false;
			std::lock_guard<std::mutex> lock (mtx);
			takeOver ();
		} else if (hasPending.load () && mtx.try_lock ()) {
			takeOver ();
			mtx.unlock ();
		}
		apply ();
		runCommands ();

		// the notes of this block, in the order the hands need them
		IEventList* events = data.inputEvents;
		const int32 numEvents = events ? std::min ((int32)kMaxEvents, events->getEventCount ()) : 0;
		int count = 0;
		for (int32 i = 0; i < numEvents; i++) {
			Event e;
			if (events->getEvent (i, e) != kResultOk || (e.type != Event::kNoteOnEvent && e.type != Event::kNoteOffEvent)) continue;
			int at = count++;
			for (; at > 0 && before (e, evs[at - 1]); at--) evs[at] = evs[at - 1];
			evs[at] = e;
		}

		const int32 n = data.numSamples;
		int ei = 0;
		if (n <= 0 || data.numOutputs < 1 || !data.outputs[0].channelBuffers32 || data.outputs[0].numChannels < 1) {
			for (; ei < count; ei++) handle (evs[ei]);
			resolveChord ();
			return kResultOk;
		}
		AudioBusBuffers& out = data.outputs[0];
		float* out0 = out.channelBuffers32[0];
		float* out1 = out.numChannels > 1 ? out.channelBuffers32[1] : nullptr;
		std::memset (out0, 0, n * sizeof (float));
		if (out1) std::memset (out1, 0, n * sizeof (float));

		int32 pos = 0;
		bool sounded = false;
		while (pos < n) {
			int32 end = n;
			for (; ei < count; ei++) {
				if (evs[ei].sampleOffset > pos) { end = std::min (end, evs[ei].sampleOffset); break; }
				handle (evs[ei]);
			}
			resolveChord ();
			sounded |= eng.render (out0 + pos, out1 ? out1 + pos : nullptr, end - pos);
			pos = end;
		}
		for (; ei < count; ei++) handle (evs[ei]);
		resolveChord ();
		out.silenceFlags = sounded ? 0 : (out1 ? 3 : 1);
		return kResultOk;
	}

	// ---------- the window (its thread) ----------

	IPlugView* PLUGIN_API createView (FIDString name) SMTG_OVERRIDE;
	void editorGone (Editor* e) { if (editor == e) editor = nullptr; }
	std::string bankFolder () const { return folderOf (wantedId ()); }

	// A parameter changed from outside the window (automation, a preset, the project): the window follows.
	tresult PLUGIN_API setParamNormalized (ParamID id, ParamValue v) SMTG_OVERRIDE
	{
		const tresult r = SingleComponentEffect::setParamNormalized (id, v);
		if (!fromEditor && id < kNumParams) tellWindow (id, v);
		return r;
	}
	void tellWindow (ParamID id, ParamValue v);

	// A message from the page (see ui/engine.js).
	void fromPage (const std::string& text, web::Panel& panel)
	{
		json::Value m;
		if (!json::Parser (text).parse (m)) return;
		const std::string t = m["t"].str;
		if (t == "hello") panel.post (stateJson ());
		else if (t == "edit") {
			const int id = (int)m["id"].number (-1);
			const double v = std::min (1.0, std::max (0.0, m["v"].number ()));
			if (id < 0 || id >= kSaved) return;
			fromEditor = true;
			beginEdit (id); SingleComponentEffect::setParamNormalized (id, v); performEdit (id, v); endEdit (id);
			fromEditor = false;
		} else if (t == "drag") {
			std::vector<int> notes;
			const json::Value& n = m["notes"];
			for (size_t i = 0; i < n.size () && i < 12; i++) { const int v = (int)n[i].number (-1); if (v >= 0 && v < 128) notes.push_back (v); }
			const json::Value& f = m["frets"];
			if (!notes.empty () && f.size () == 6) {
				Shape sh; sh.key = keyOf (notes);
				for (int k = 0; k < 6; k++) sh.frets[k] = (int8_t)f[(size_t)k].number (-1);
				keepShape (sh);
			}
			if (!notes.empty ()) dragChord (m["name"].str, notes, panel.hwnd);
		} else if (t == "play") {
			Cmd c;
			const std::string op = m["op"].str;
			c.op = op == "strum" ? Cmd::kStrum : op == "pick" ? Cmd::kPick : op == "pluck" ? Cmd::kPluck : op == "legato" ? Cmd::kLegato
			     : op == "release" ? Cmd::kRelease : op == "damp" ? Cmd::kDamp : op == "chord" ? Cmd::kChord : op == "noteOn" ? Cmd::kNoteOn
			     : op == "noteOff" ? Cmd::kNoteOff : op == "ringOff" ? Cmd::kRingOff : -1;
			if (c.op < 0) return;
			c.s = (int)m["s"].number (); c.fret = (int)m["fret"].number (); c.dir = (int)m["dir"].number (1);
			c.art = (int)m["art"].number (-1); c.from = (int)m["from"].number (); c.kind = (int)m["kind"].number (-1);
			c.midi = (int)m["midi"].number (); c.vel = m["vel"].number (80); c.later = std::min (1.0, std::max (0.0, m["later"].number ()));
			const json::Value& f = m["frets"];
			c.open = f.type != json::Value::Arr;
			for (int k = 0; k < 6; k++) c.frets[k] = (int)f[(size_t)k].number (-1);
			cmds.push (c);
		}
	}

	// A chord pad dragged out of the window: a one-bar MIDI file of its notes, dragged on as a file,
	// so Cubase makes a part of it where it is dropped. The files live in %TEMP%\Knifty.
	static void dragChord (const std::string& name, const std::vector<int>& notes, HWND from)
	{
		std::string safe;
		for (char ch : name) safe += std::strchr ("/\\:*?\"<>|", ch) && ch ? '-' : ch;
		if (safe.empty ()) safe = "Chord";
		wchar_t tmp[MAX_PATH] = L"";
		GetTempPathW (MAX_PATH, tmp);
		const std::filesystem::path dir = std::filesystem::path (tmp) / "Knifty";
		std::error_code ec;
		std::filesystem::create_directories (dir, ec);
		const std::filesystem::path file = dir / std::filesystem::u8path (safe + ".mid");
		// type 0, 480 ticks a beat, the notes held for four beats
		std::string trk;
		auto vlq = [&] (unsigned v) { unsigned char b[5]; int k = 0; b[k++] = v & 0x7f; while (v >>= 7) b[k++] = (unsigned char)(0x80 | (v & 0x7f)); while (k) trk += (char)b[--k]; };
		for (int nt : notes) { vlq (0); trk += (char)0x90; trk += (char)nt; trk += (char)90; }
		bool first = true;
		for (int nt : notes) { vlq (first ? 1920 : 0); first = false; trk += (char)0x80; trk += (char)nt; trk += (char)0; }
		vlq (0); trk += "\xff\x2f"; trk += (char)0;
		std::string mid = std::string ("MThd\0\0\0\x06\0\0\0\x01\x01\xe0", 14) + "MTrk";
		const unsigned L = (unsigned)trk.size ();
		mid += (char)(L >> 24); mid += (char)(L >> 16); mid += (char)(L >> 8); mid += (char)L;
		mid += trk;
		{ std::ofstream o (file, std::ios::binary); o.write (mid.data (), (std::streamsize)mid.size ()); if (!o) return; }
		IShellItem* item = nullptr;
		if (FAILED (SHCreateItemFromParsingName (file.wstring ().c_str (), nullptr, IID_IShellItem, (void**)&item)) || !item) return;
		IDataObject* data = nullptr;
		if (SUCCEEDED (item->BindToHandler (nullptr, BHID_DataObject, IID_IDataObject, (void**)&data)) && data) {
			DWORD effect = 0;
			SHDoDragDrop (from, data, nullptr, DROPEFFECT_COPY, &effect);
			data->Release ();
		}
		item->Release ();
	}

	// ---------- your shapes: a chord dragged from the window keeps the fingering it was made with ----------
	// A MIDI part only says which notes are held; without this the hand would work out a shape of its own.
	// Keyed by the notes (pitch classes and the bass), saved with the project.
	struct Shape { uint32_t key = 0; int8_t frets[6] = {}; };
	static uint32_t keyOf (const std::vector<int>& notes)
	{
		int lo = 128; uint32_t pcs = 0;
		for (int n : notes) { lo = std::min (lo, n); pcs |= 1u << (n % 12); }
		return (uint32_t)(lo % 12) << 12 | pcs;
	}
	std::mutex shapeMtx;
	std::vector<Shape> shapesUi;     // the window's side and the project's copy; the audio thread has its own
	void keepShape (const Shape& sh)
	{
		{
			std::lock_guard<std::mutex> l (shapeMtx);
			shapesUi.erase (std::remove_if (shapesUi.begin (), shapesUi.end (), [&] (const Shape& x) { return x.key == sh.key; }), shapesUi.end ());
			shapesUi.push_back (sh);
			if (shapesUi.size () > kShapes) shapesUi.erase (shapesUi.begin ());
		}
		Cmd c; c.op = Cmd::kShape; c.midi = (int)sh.key; c.open = false;
		for (int k = 0; k < 6; k++) c.frets[k] = sh.frets[k];
		cmds.push (c);
	}

	// Everything the window needs to start: every parameter, the chord in the hand, the hand's position.
	std::string stateJson ()
	{
		std::string out = "{\"t\":\"state\",\"norm\":[";
		char b[64];
		for (int id = 0; id < kNumParams; id++) { std::snprintf (b, sizeof b, "%s%.17g", id ? "," : "", getParamNormalized (id)); out += b; }
		out += "],\"chord\":";
		if (eng.hasChord) { out += "["; for (int k = 0; k < 6; k++) { std::snprintf (b, sizeof b, "%s%d", k ? "," : "", eng.chord[k]); out += b; } out += "]"; }
		else out += "null";
		std::snprintf (b, sizeof b, ",\"pos\":%d}", eng.hand.pos);
		return out + b;
	}

	// What the guitar played since the last call, for the neck. Empty when nothing.
	std::string toldJson ()
	{
		std::string out;
		char b[96];
		eng.told.drain ([&] (const guitar::Told& t) {
			std::snprintf (b, sizeof b, "%s[%d,%d,%d,%d,%.1f,%d,%d,%d,%d,%d,%d,%d]", out.empty () ? "" : ",", (int)t.kind, t.s, t.fret, t.art, t.vel, t.pos,
			               t.frets[0], t.frets[1], t.frets[2], t.frets[3], t.frets[4], t.frets[5]);
			out += b;
		});
		return out.empty () ? out : "{\"t\":\"told\",\"list\":[" + out + "]}";
	}

	// The page's files: index.html, style.css and js/ from Resources/ui, the guitars' bank.json files from the banks.
	bool serve (const std::string& path, std::string& body, std::string& type)
	{
		if (path.find ("..") != std::string::npos || path.find (':') != std::string::npos) return false;
		std::filesystem::path f;
		if (path.rfind ("bank/", 0) == 0) {
			if (path.size () < 5 || path.compare (path.size () - 5, 5, ".json") != 0) return false; // only the descriptions, not the recordings
			f = root / std::filesystem::u8path (path.substr (5));
		} else f = resources () / "ui" / std::filesystem::u8path (path.empty () ? "index.html" : path);
		if (!guitar::readFile (f, body)) return false;
		type = web::typeOf (path);
		return true;
	}

	// The state is a list of (parameter id, value 0..1), so a later version may add parameters.
	tresult PLUGIN_API getState (IBStream* state) SMTG_OVERRIDE
	{
		IBStreamer s (state, kLittleEndian);
		s.writeInt32 (kStateVersion);
		s.writeInt32 (kSaved);
		for (int32 id = 0; id < kSaved; id++) { s.writeInt32 (id); s.writeDouble (norm[id]); }
		// then your shapes (an older version stops reading before them)
		std::lock_guard<std::mutex> l (shapeMtx);
		s.writeInt32 (0x454E494D); // "MINE"
		s.writeInt32 ((int32)shapesUi.size ());
		for (const Shape& sh : shapesUi) { s.writeInt32 ((int32)sh.key); for (int8_t f : sh.frets) s.writeInt8 (f); }
		return kResultOk;
	}

	tresult PLUGIN_API setState (IBStream* state) SMTG_OVERRIDE
	{
		IBStreamer s (state, kLittleEndian);
		int32 version = 0, count = 0;
		if (!s.readInt32 (version) || !s.readInt32 (count) || version != kStateVersion) return kResultFalse;
		for (int i = 0; i < count; i++) {
			int32 id; double v;
			if (!s.readInt32 (id) || !s.readDouble (v)) return kResultFalse;
			if (id >= 0 && id < kSaved) {
				v = std::min (1.0, std::max (0.0, v));
				norm[id] = v;
				SingleComponentEffect::setParamNormalized (id, v);
			}
		}
		int32 tag = 0, n = 0;
		if (s.readInt32 (tag) && tag == 0x454E494D && s.readInt32 (n))
			for (int32 i = 0; i < n && i < (int32)kShapes; i++) {
				Shape sh; int32 key = 0;
				if (!s.readInt32 (key)) break;
				sh.key = (uint32_t)key;
				bool ok = true;
				for (int8_t& f : sh.frets) { int8 v; if (!s.readInt8 (v)) { ok = false; break; } f = v; }
				if (!ok) break;
				keepShape (sh);
			}
		if (componentHandler) componentHandler->restartComponent (kParamValuesChanged);
		return kResultOk;
	}

private:
	std::atomic<double> norm[kNumParams]; // every parameter, 0..1

	// ---------- playing (audio thread) ----------

	static constexpr int kMaxEvents = 512;
	guitar::Engine eng;
	Event evs[kMaxEvents];
	double sampleRate = 48000;
	double zoneAt[kSplit];          // chord keys: when each went down (on the engine's clock, in seconds), or -1
	int owner[6] = {-1, -1, -1, -1, -1, -1}; // the strum key each string last answered to
	bool zoneDirty = false, applied = false, melody = false, ring = false, haveChord = false;
	int capo = 0, chordPcs[12] = {}, chordCount = 0, chordBass = 0;
	uint32_t jitter = 0x9E3779B9u;
	static constexpr int kKnown = 64;
	struct Known { uint32_t key = 0; bool ok = false; int frets[6] = {}; };
	Known known[kKnown];
	unsigned nextKnown = 0;

	// Chords mode, at one moment: chord keys leave before the new ones arrive, and the chord is in the hand before the strum.
	int rank (const Event& e) const
	{
		if (melody) return 0;
		const bool on = e.type == Event::kNoteOnEvent && e.noteOn.velocity > 0;
		const int pitch = e.type == Event::kNoteOnEvent ? e.noteOn.pitch : e.noteOff.pitch;
		return (pitch < kSplit ? 0 : 2) + (on ? 1 : 0);
	}
	bool before (const Event& a, const Event& b) const
	{
		return a.sampleOffset != b.sampleOffset ? a.sampleOffset < b.sampleOffset : rank (a) < rank (b);
	}

	void takeOver () // called with mtx held
	{
		if (!pending) return;
		eng.useBank (pending);
		pending.reset ();
		hasPending = false;
		for (int& o : owner) o = -1;
		refinger ();
	}

	// The parameters, as the guitar understands them.
	void apply ()
	{
		guitar::Settings& p = eng.p;
		const double now = eng.now ();
		p.volume = norm[kVolume] * kVolumeMax;
		p.legato = pickOf (norm[kLegato], 3);
		p.palm = norm[kPalm] >= 0.5;
		p.dbl = norm[kDouble] >= 0.5;
		p.cycle = pickOf (norm[kTakes], 3);
		p.strumTime = (kStrumLo + norm[kStrumTime] * (kStrumHi - kStrumLo)) / 1000;
		p.room = norm[kRoom] * kRoomMax;
		p.resonance = norm[kResonance];
		p.humanize = norm[kHumanize];
		p.vibrato = norm[kVibrato] * 35;
		p.bend = (norm[kBend] * 2 - 1) * 200;
		const bool mel = pickOf (norm[kMode], 2) == 1;
		if (mel != melody || !applied) {
			if (applied) { eng.allOff (); for (int& o : owner) o = -1; }
			melody = mel;
		}
		const bool r = norm[kLetRing] >= 0.5 || norm[kPedal] >= 0.5;
		if (ring && !r) // pedal up: stop every string that no key is holding
			for (int s = 0; s < 6; s++) if (owner[s] < 0 && !eng.keyed (s)) eng.release (s, now);
		ring = r; p.letRing = r;
		eng.hand.openFirst = norm[kOpenFirst] >= 0.5;
		const int pos = 1 + (int)std::lround (norm[kPosition] * (kPosMax - 1));
		if (pos != eng.hand.pos || !applied) eng.hand.setPosition (pos);
		const int c = (int)std::lround (norm[kCapo] * kCapoMax);
		if (c != capo || !applied) { capo = c; eng.setCapo (c); refinger (); }
		applied = true;
	}

	// ---------- playing from the window: its thread writes, the audio thread reads ----------

	struct Cmd {
		enum { kStrum, kPick, kPluck, kLegato, kRelease, kDamp, kChord, kNoteOn, kNoteOff, kRingOff, kShape };
		int op = -1, s = 0, fret = 0, dir = 1, art = -1, from = 0, kind = -1, midi = 0, frets[6] = {};
		bool open = true;
		double vel = 80, later = 0;
	};
	struct CmdRing {
		static constexpr unsigned kSize = 256;
		Cmd items[kSize];
		std::atomic<unsigned> w {0}, r {0};
		void push (const Cmd& c)
		{
			const unsigned i = w.load (std::memory_order_relaxed);
			if (i - r.load (std::memory_order_acquire) >= kSize) return; // full: the audio thread is not running
			items[i % kSize] = c; w.store (i + 1, std::memory_order_release);
		}
		bool pop (Cmd& c)
		{
			const unsigned i = r.load (std::memory_order_relaxed);
			if (i == w.load (std::memory_order_acquire)) return false;
			c = items[i % kSize]; r.store (i + 1, std::memory_order_release);
			return true;
		}
	};
	CmdRing cmds;
	static constexpr size_t kShapes = 64;
	Shape shapes[kShapes];         // the audio thread's copy
	int shapeCount = 0;
	Editor* editor = nullptr;
	bool fromEditor = false;

	void runCommands ()
	{
		Cmd c;
		while (cmds.pop (c)) {
			const double at = eng.now () + c.later;
			const double vel = std::min (127.0, std::max (1.0, c.vel));
			switch (c.op) {
				case Cmd::kStrum: eng.strum (c.dir < 0 ? -1 : 1, vel, at, c.art, std::max (0, std::min (5, c.from))); break;
				case Cmd::kPick: if (c.s >= 0 && c.s < 6) eng.pick (c.s, vel, at, c.art); break;
				case Cmd::kPluck: if (c.s >= 0 && c.s < 6 && c.fret >= 0) eng.pluck (c.s, c.fret, vel, at, c.art); break;
				case Cmd::kLegato: if (c.s >= 0 && c.s < 6 && c.fret >= 0) eng.legato (c.s, c.fret, vel, at, c.kind); break;
				case Cmd::kRelease: if (c.s >= 0 && c.s < 6) eng.release (c.s, at); break;
				case Cmd::kDamp: eng.damp (at); break;
				case Cmd::kChord: eng.setChord (c.open ? nullptr : c.frets, at); break;
				case Cmd::kNoteOn: eng.noteOn (c.midi, vel, at); break;
				case Cmd::kNoteOff: eng.noteOff (c.midi, at); break;
				case Cmd::kRingOff: eng.ringOff (at); break;
				case Cmd::kShape: {
					const uint32_t key = (uint32_t)c.midi;
					int i = 0;
					while (i < shapeCount && shapes[i].key != key) i++;
					if (i == shapeCount) { if (shapeCount < (int)kShapes) shapeCount++; else { std::copy (shapes + 1, shapes + kShapes, shapes); i = kShapes - 1; } }
					shapes[i].key = key;
					for (int k = 0; k < 6; k++) shapes[i].frets[k] = (int8_t)c.frets[k];
					if (haveChord) refinger ();
					break;
				}
			}
		}
	}

	// ---------- the two hands ----------

	void handle (const Event& e)
	{
		const bool on = e.type == Event::kNoteOnEvent && e.noteOn.velocity > 0;
		const int pitch = e.type == Event::kNoteOnEvent ? e.noteOn.pitch : e.noteOff.pitch;
		if (pitch < 0 || pitch > 127) return;
		const double vel = on ? std::min (127.0, std::max (1.0, std::round (e.noteOn.velocity * 127.0))) : 0;
		const double now = eng.now ();
		if (melody) { if (on) eng.noteOn (pitch, vel, now); else eng.noteOff (pitch, now); }
		else if (pitch < kSplit) chordKey (pitch, on, now);
		else { resolveChord (); strumKey (pitch, vel, now); }
	}

	void chordKey (int note, bool on, double now)
	{
		if (on) { zoneAt[note] = now; zoneDirty = true; return; }
		const double t = zoneAt[note];
		zoneAt[note] = -1;
		if (t < 0) return;
		// A key lifted while newer ones stay down is a chord change played legato: what is still held is the chord.
		// Keys that went down together and come up one by one are only the hand leaving; the chord stays.
		for (double u : zoneAt) if (u >= 0 && u - t > 0.08) { zoneDirty = true; break; }
	}

	// The chord keys that are down, turned into a shape. Done once, when all the keys of a moment are in.
	void resolveChord ()
	{
		if (!zoneDirty) return;
		zoneDirty = false;
		int pcs[kSplit], n = 0;
		for (int i = 0; i < kSplit; i++) if (zoneAt[i] >= 0) pcs[n++] = i % 12;
		if (n < 2) return;
		chordCount = 0;
		for (int i = 0; i < n; i++) {
			bool seen = false;
			for (int k = 0; k < chordCount; k++) if (chordPcs[k] == pcs[i]) seen = true;
			if (!seen) chordPcs[chordCount++] = pcs[i];
		}
		chordBass = pcs[0];
		haveChord = true;
		refinger ();
	}
	void refinger ()
	{
		if (!haveChord) return;
		{ // a shape you made for these notes
			uint32_t key = (uint32_t)chordBass << 12;
			for (int i = 0; i < chordCount; i++) key |= 1u << chordPcs[i];
			for (int i = 0; i < shapeCount; i++) if (shapes[i].key == key) {
				int f[6]; for (int k = 0; k < 6; k++) f[k] = shapes[i].frets[k];
				eng.setChord (f, eng.now ());
				return;
			}
		}
		// working a shape out can take a millisecond or two; a chord met before is remembered
		uint32_t key = (uint32_t)chordBass << 12 | (uint32_t)capo << 16 | (uint32_t)eng.frets () << 20;
		for (int i = 0; i < chordCount; i++) key |= 1u << chordPcs[i];
		const Known* k = nullptr;
		for (const Known& c : known) if (c.key == key) { k = &c; break; }
		if (!k) {
			fing::Chord found;
			Known& slot = known[nextKnown++ % kKnown];
			slot.key = key; slot.ok = fing::fingerChord (chordPcs, chordCount, chordBass, capo, eng.frets (), found);
			if (slot.ok) std::copy (found.frets.begin (), found.frets.end (), slot.frets);
			k = &slot;
		}
		if (k->ok) eng.setChord (k->frets, eng.now ());
	}

	// The strum keys, counted from middle C. A strum rings while its key is held.
	void strumKey (int note, double vel, double now)
	{
		if (vel <= 0) {
			for (int s = 0; s < 6; s++) if (owner[s] == note) { owner[s] = -1; if (!eng.p.letRing) eng.release (s, now); }
			return;
		}
		int sounding[6], n = 0;
		for (int s = 0; s < 6; s++) if (eng.fretOf (s) >= 0) sounding[n++] = s;
		const int top = n ? sounding[std::max (0, n - 3)] : 0; // the lowest of the top three strings
		auto all = [&] (int dir, int art, int from) {
			jitter ^= jitter << 13; jitter ^= jitter >> 17; jitter ^= jitter << 5;
			const double v = std::min (127.0, std::max (1.0, vel + (jitter / 4294967296.0 * 10 - 5) * std::min (1.0, eng.p.humanize)));
			eng.strum (dir, v, now, art, from);
			for (int s = from; s < 6; s++) owner[s] = note;
		};
		auto one = [&] (int s) { if (s >= 0) { eng.pick (s, vel, now); owner[s] = note; } };
		static const int strings[10] = {0, -1, 1, -1, 2, 3, -1, 4, -1, 5}; // next octave, C to A: strings 6 to 1
		const int k = note - kSplit;
		switch (k) {
			case 0: all (1, -1, 0); break;                 // C   down
			case 2: all (-1, -1, 0); break;                // D   up
			case 1: all (1, guitar::kPalm, 0); break;      // C#  down, palm muted
			case 3: all (-1, guitar::kPalm, 0); break;     // D#  up, palm muted
			case 4: all (1, -1, top); break;               // E   down on the top three strings
			case 5: all (-1, -1, top); break;              // F   up on the top three strings
			case 7: all (1, guitar::kDead, 0); break;      // G   muted strum down
			case 9: all (-1, guitar::kDead, 0); break;     // A   muted strum up
			case 6: one (n > 0 ? sounding[0] : -1); break; // F#  the bass string
			case 8: one (n > 1 ? sounding[1] : -1); break; // G#  the string above the bass
			case 11: for (int& o : owner) o = -1; eng.damp (now); break; // B   stop
			default: if (k >= 12 && k <= 21) one (strings[k - 12]);
		}
	}

	// ---------- reading the recordings (helper thread) ----------

	std::filesystem::path root;
	std::thread worker;
	std::atomic<bool> quit {false}, rush {false}, hasPending {false};
	std::atomic<int> doneId {-1};       // the guitar that is wholly in memory (or could not be read)
	std::mutex mtx;                     // guards pending
	guitar::BankPtr pending;            // a guitar read, waiting for the audio thread
	std::vector<guitar::BankPtr> made;  // every bank still alive; the helper frees one only when nobody else holds it

	// Guitar and pickup as one number.
	int wantedId () const
	{
		const int g = pickOf (norm[kGuitar], 4);
		return g == 2 ? 10 + pickOf (norm[kPickup], 5) : g;
	}
	static std::string folderOf (int id)
	{
		return id >= 10 ? std::string ("strat-") + kPickupIds[id - 10] : id == 0 ? "steel" : id == 1 ? "nylon" : "emily";
	}

	void work ()
	{
		SetThreadPriority (GetCurrentThread (), THREAD_PRIORITY_BELOW_NORMAL); // never in the way of the audio
		int have = -1;
		while (!quit) {
			if (!rush) std::this_thread::sleep_for (std::chrono::milliseconds (15));
			{ // free the banks that nothing plays any more
				std::lock_guard<std::mutex> lock (mtx);
				made.erase (std::remove_if (made.begin (), made.end (), [] (const guitar::BankPtr& b) { return b.use_count () == 1; }), made.end ());
			}
			const int want = wantedId ();
			if (want == have) continue;
			doneId = -1;
			guitar::BankPtr bank = root.empty () ? nullptr : guitar::readBank (root / folderOf (want));
			if (!bank) { have = want; doneId = want; continue; } // not there: the plugin stays silent
			const std::vector<int> order = guitar::loadOrder (*bank);
			std::atomic<int> next {0};
			std::atomic<bool> published {false};
			auto publish = [&] {
				if (published.exchange (true)) return;
				std::lock_guard<std::mutex> lock (mtx);
				made.push_back (bank);
				pending = bank;
				hasPending = true;
			};
			const int first = std::min ((int)order.size (), 48); // enough of the neck to play on at once
			auto one = [&] {
				SetThreadPriority (GetCurrentThread (), THREAD_PRIORITY_BELOW_NORMAL);
				for (int i; (i = next++) < (int)order.size () && !quit && wantedId () == want;) {
					guitar::loadSample (*bank, order[i]);
					if (i == first && !rush) publish ();
				}
			};
			const int threads = std::max (1, std::min (4, (int)std::thread::hardware_concurrency () - 1));
			std::vector<std::thread> pool;
			for (int t = 1; t < threads; t++) pool.emplace_back (one);
			one ();
			for (std::thread& t : pool) t.join ();
			if (quit || wantedId () != want) { have = -1; continue; } // another guitar was chosen meanwhile
			bank->complete = true;
			publish ();
			have = want;
			doneId = want;
		}
	}
};

// The plugin's window: the page, in WebView2 (see webpanel.h and ui/engine.js).
class Editor : public FObject, public IPlugView, public IPlugViewContentScaleSupport {
public:
	explicit Editor (Plugin* p) : plugin (p) { plugin->addRef (); }
	~Editor () override { panel.close (); plugin->editorGone (this); plugin->release (); }

	tresult PLUGIN_API isPlatformTypeSupported (FIDString type) SMTG_OVERRIDE { return std::strcmp (type, kPlatformTypeHWND) == 0 ? kResultTrue : kResultFalse; }
	tresult PLUGIN_API attached (void* parent, FIDString type) SMTG_OVERRIDE
	{
		if (std::strcmp (type, kPlatformTypeHWND) != 0) return kResultFalse;
		panel.serve = [this] (const std::string& path, std::string& body, std::string& t) { return plugin->serve (path, body, t); };
		panel.onMessage = [this] (const std::string& m) { plugin->fromPage (m, panel); };
		panel.onTimer = [this] { const std::string t = plugin->toldJson (); if (!t.empty ()) panel.post (t); };
		panel.onError = [this] (const std::string& why) { showError (why); };
		panel.open ((HWND)parent, rect.getWidth (), rect.getHeight (), "guitar.knifty", "index.html?bank=" + plugin->bankFolder ());
		return kResultOk;
	}
	tresult PLUGIN_API removed () SMTG_OVERRIDE { if (note) { DestroyWindow (note); note = nullptr; } panel.close (); return kResultOk; }
	tresult PLUGIN_API onWheel (float) SMTG_OVERRIDE { return kResultFalse; }
	tresult PLUGIN_API onKeyDown (char16, int16, int16) SMTG_OVERRIDE { return kResultFalse; }
	tresult PLUGIN_API onKeyUp (char16, int16, int16) SMTG_OVERRIDE { return kResultFalse; }
	tresult PLUGIN_API getSize (ViewRect* r) SMTG_OVERRIDE { if (!r) return kInvalidArgument; *r = rect; return kResultOk; }
	tresult PLUGIN_API onSize (ViewRect* r) SMTG_OVERRIDE
	{
		if (!r) return kInvalidArgument;
		rect = *r;
		panel.resize (rect.getWidth (), rect.getHeight ());
		return kResultOk;
	}
	tresult PLUGIN_API onFocus (TBool) SMTG_OVERRIDE { return kResultOk; }
	// WebView2 follows the screen's scale by itself; the page only has to fill the window it is given
	tresult PLUGIN_API setContentScaleFactor (ScaleFactor) SMTG_OVERRIDE { panel.fit (); return kResultOk; }
	tresult PLUGIN_API setFrame (IPlugFrame* f) SMTG_OVERRIDE { frame = f; return kResultOk; }
	tresult PLUGIN_API canResize () SMTG_OVERRIDE { return kResultTrue; }
	tresult PLUGIN_API checkSizeConstraint (ViewRect* r) SMTG_OVERRIDE
	{
		if (!r) return kInvalidArgument;
		if (r->getWidth () < kMinW) r->right = r->left + kMinW;
		if (r->getHeight () < kMinH) r->bottom = r->top + kMinH;
		return kResultOk;
	}

	web::Panel panel;

	OBJ_METHODS (Editor, FObject)
	DEFINE_INTERFACES
		DEF_INTERFACE (IPlugView)
		DEF_INTERFACE (IPlugViewContentScaleSupport)
	END_DEFINE_INTERFACES (FObject)
	REFCOUNT_METHODS (FObject)

private:
	static constexpr int kMinW = 720, kMinH = 480;
	Plugin* plugin;
	IPlugFrame* frame = nullptr;
	ViewRect rect {0, 0, 1000, 720};
	HWND note = nullptr;

	void showError (const std::string& why)
	{
		if (!panel.hwnd || note) return;
		const std::wstring text = web::widen ("Knifty Guitar could not show its window: " + why + ". The sound and the parameters work as before.");
		note = CreateWindowExW (0, L"STATIC", text.c_str (), WS_CHILD | WS_VISIBLE | SS_CENTER, 20, 40, rect.getWidth () - 40, 80, panel.hwnd, nullptr, nullptr, nullptr);
	}
};

IPlugView* PLUGIN_API Plugin::createView (FIDString name)
{
	if (!name || std::strcmp (name, ViewType::kEditor) != 0) return nullptr;
	if (editor) return nullptr; // one window at a time
	editor = new Editor (this);
	return editor;
}

void Plugin::tellWindow (ParamID id, ParamValue v)
{
	if (!editor) return;
	char b[96];
	std::snprintf (b, sizeof b, "{\"t\":\"param\",\"id\":%u,\"v\":%.17g}", (unsigned)id, v);
	editor->panel.post (b);
}

} // namespace knifty

BEGIN_FACTORY_DEF ("Knifty", "", "")
	DEF_CLASS2 (INLINE_UID_FROM_FUID (knifty::kClassId), PClassInfo::kManyInstances, kVstAudioEffectClass,
	            "Knifty Guitar", 0, "Instrument|Sampler", "1.5.0", kVstVersionString,
	            knifty::Plugin::createInstance)
END_FACTORY
