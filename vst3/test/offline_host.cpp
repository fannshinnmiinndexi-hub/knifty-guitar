// A tiny host that loads the built plugin and plays notes through it the way Cubase would:
// audio in blocks, notes as MIDI events, parameters as parameter changes.
// Output is raw stereo float (left, right, left, ...), for comparing or listening.
//
// usage: offline_host plugin.vst3 out.f32 sr mode seconds notes [params] [changes] [blockSize]
//   mode:    offline (a mixdown: the plugin may wait for its recordings) or realtime
//            (the host first waits `realtime:SECONDS` for the plugin to get ready, default 8)
//   notes:   comma list of note@seconds:velocity[:length], velocity 0..1, length in seconds (default 1); or -
//   params:  comma list of id=normalized, sent in the first block; or -
//   changes: comma list of id=normalized@seconds, sent as parameter changes while it plays; or -
// It also checks that the plugin maps the sustain pedal, the mod wheel and the pitch bend.
#include "public.sdk/source/vst/hosting/eventlist.h"
#include "public.sdk/source/vst/hosting/hostclasses.h"
#include "public.sdk/source/vst/hosting/module.h"
#include "public.sdk/source/vst/hosting/parameterchanges.h"
#include "public.sdk/source/vst/hosting/processdata.h"
#include "pluginterfaces/vst/ivstaudioprocessor.h"
#include "pluginterfaces/vst/ivstcomponent.h"
#include "pluginterfaces/vst/ivsteditcontroller.h"
#include "pluginterfaces/vst/ivstmidicontrollers.h"

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

using namespace Steinberg;
using namespace Steinberg::Vst;

struct Note { int pitch; long at; float vel; bool on; };
struct Change { int id; double v; long at; };

int main (int argc, char** argv)
{
	if (argc < 7) { fprintf (stderr, "usage: see source\n"); return 1; }
	const double sr = atof (argv[3]);
	const std::string mode = argv[4];
	const bool offline = mode == "offline";
	const double waitSec = mode.rfind ("realtime:", 0) == 0 ? atof (mode.substr (9).c_str ()) : 8;
	const long total = (long)(atof (argv[5]) * sr);
	const int block = argc > 9 ? atoi (argv[9]) : 512;

	std::string err;
	auto module = VST3::Hosting::Module::create (argv[1], err);
	if (!module) { fprintf (stderr, "load failed: %s\n", err.c_str ()); return 1; }
	IPtr<IComponent> comp;
	for (auto& ci : module->getFactory ().classInfos ())
		if (ci.category () == kVstAudioEffectClass) {
			comp = module->getFactory ().createInstance<IComponent> (ci.ID ());
			fprintf (stderr, "%s | %s | %s\n", ci.name ().c_str (), ci.vendor ().c_str (), ci.subCategoriesString ().c_str ());
			break;
		}
	if (!comp) { fprintf (stderr, "no effect class\n"); return 1; }
	HostApplication host;
	if (comp->initialize (&host) != kResultOk) { fprintf (stderr, "initialize failed\n"); return 1; }
	FUnknownPtr<IAudioProcessor> proc (comp);
	FUnknownPtr<IEditController> ctrl (comp);
	FUnknownPtr<IMidiMapping> map (comp);
	if (ctrl) fprintf (stderr, "%d parameters, %d audio outputs, %d event inputs\n", (int)ctrl->getParameterCount (),
	                   (int)comp->getBusCount (kAudio, kOutput), (int)comp->getBusCount (kEvent, kInput));
	if (map) {
		ParamID a = 999, b = 999, c = 999;
		map->getMidiControllerAssignment (0, 0, kCtrlSustainOnOff, a); map->getMidiControllerAssignment (0, 0, kCtrlModWheel, b); map->getMidiControllerAssignment (0, 0, kPitchBend, c);
		fprintf (stderr, "midi map: pedal -> %d, wheel -> %d, bend -> %d\n", (int)a, (int)b, (int)c);
	} else fprintf (stderr, "no midi mapping\n");

	std::vector<Note> notes;
	if (std::string (argv[6]) != "-") {
		std::stringstream ss (argv[6]); std::string t;
		while (std::getline (ss, t, ',')) {
			const auto a = t.find ('@'), c = t.find (':'), c2 = t.find (':', c + 1);
			const int pitch = atoi (t.substr (0, a).c_str ());
			const double at = atof (t.substr (a + 1, c - a - 1).c_str ());
			const float vel = (float)atof (t.substr (c + 1, c2 == std::string::npos ? std::string::npos : c2 - c - 1).c_str ());
			const double len = c2 == std::string::npos ? 1 : atof (t.substr (c2 + 1).c_str ());
			notes.push_back ({pitch, (long)(at * sr), vel, true});
			notes.push_back ({pitch, (long)((at + len) * sr), 0, false});
		}
	}
	std::vector<std::pair<int, double>> params;
	const std::string p7 = argc > 7 ? argv[7] : "-";
	if (p7 != "-") {
		std::stringstream ss (p7); std::string t;
		while (std::getline (ss, t, ',')) { auto eq = t.find ('='); params.push_back ({atoi (t.substr (0, eq).c_str ()), atof (t.substr (eq + 1).c_str ())}); }
	}
	std::vector<Change> later;
	if (argc > 8 && std::string (argv[8]) != "-") {
		std::stringstream ss (argv[8]); std::string t;
		while (std::getline (ss, t, ',')) { const auto eq = t.find ('='), a = t.find ('@');
		  later.push_back ({atoi (t.substr (0, eq).c_str ()), atof (t.substr (eq + 1, a - eq - 1).c_str ()), (long)(atof (t.substr (a + 1).c_str ()) * sr)}); }
	}

	SpeakerArrangement out = SpeakerArr::kStereo;
	if (proc->setBusArrangements (nullptr, 0, &out, 1) != kResultTrue) fprintf (stderr, "bus arrangement refused\n");
	ProcessSetup setup {offline ? kOffline : kRealtime, kSample32, block, sr};
	proc->setupProcessing (setup);
	comp->activateBus (kAudio, kOutput, 0, true);
	comp->activateBus (kEvent, kInput, 0, true);
	comp->setActive (true);
	proc->setProcessing (true);

	HostProcessData data;
	data.prepare (*comp, 0, kSample32); // 0: we pass our own buffers
	data.processMode = offline ? kOffline : kRealtime;
	std::vector<float> outL (block), outR (block), result;
	float* outs[2] = {outL.data (), outR.data ()};
	data.setChannelBuffers (kOutput, 0, outs, 2);
	EventList events;
	ParameterChanges changes;
	data.inputEvents = &events;
	data.inputParameterChanges = &changes;

	const auto t0 = std::chrono::steady_clock::now ();
	if (!offline) { // a real-time host keeps calling process; the plugin gets ready in the meantime
		const long warm = (long)(waitSec * sr / block);
		for (long b = 0; b < warm; b++) {
			events.clear (); changes.clearQueue ();
			if (b == 0) for (auto& [id, v] : params) { int32 qi, pi; changes.addParameterData (id, qi)->addPoint (0, v, pi); }
			data.numSamples = block;
			proc->process (data);
			std::this_thread::sleep_for (std::chrono::microseconds ((long)(1e6 * block / sr)));
		}
	}
	double worst = 0;
	const auto t1 = std::chrono::steady_clock::now ();
	for (long pos = 0; pos < total; pos += block) {
		events.clear (); changes.clearQueue ();
		if (pos == 0 && offline) for (auto& [id, v] : params) { int32 qi, pi; changes.addParameterData (id, qi)->addPoint (0, v, pi); }
		for (const Change& c : later) if (c.at >= pos && c.at < pos + block) { int32 qi, pi; changes.addParameterData (c.id, qi)->addPoint ((int32)(c.at - pos), c.v, pi); }
		for (const Note& n : notes) if (n.at >= pos && n.at < pos + block) {
			Event e {}; e.sampleOffset = (int32)(n.at - pos);
			if (n.on) { e.type = Event::kNoteOnEvent; e.noteOn.pitch = (int16)n.pitch; e.noteOn.velocity = n.vel; e.noteOn.noteId = -1; }
			else { e.type = Event::kNoteOffEvent; e.noteOff.pitch = (int16)n.pitch; e.noteOff.noteId = -1; }
			events.addEvent (e);
		}
		data.numSamples = block;
		const auto b0 = std::chrono::steady_clock::now ();
		if (proc->process (data) != kResultOk) { fprintf (stderr, "process failed\n"); return 1; }
		if (pos > 0) worst = std::max (worst, std::chrono::duration<double> (std::chrono::steady_clock::now () - b0).count ());
		for (int i = 0; i < block; i++) { result.push_back (outL[i]); result.push_back (outR[i]); }
	}
	const auto t2 = std::chrono::steady_clock::now ();
	fprintf (stderr, "processed %.1f s of sound in %.2f s (ready after %.2f s); slowest block %.2f ms of %.2f ms\n", total / sr,
	         std::chrono::duration<double> (t2 - t1).count (), std::chrono::duration<double> (t1 - t0).count (), worst * 1000, 1000.0 * block / sr);
	proc->setProcessing (false);
	comp->setActive (false);
	data.unprepare ();
	comp->terminate ();

	FILE* f = fopen (argv[2], "wb");
	fwrite (result.data (), 4, result.size (), f);
	fclose (f);
	return 0;
}
