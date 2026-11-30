#!/usr/bin/env python3
"""Fast, dependency-free syntax checks for the MEHRAN MSH web app."""
from html.parser import HTMLParser
from pathlib import Path
import subprocess
import tempfile
import textwrap
import sys
import json

ROOT = Path(__file__).resolve().parents[1]
HTML_FILES = [ROOT / "index.html", ROOT / "music-studio.html"]
WORKER_FILE = ROOT / "worker.js"
ENGINE_FILE = ROOT / "engine" / "server.py"
SAMPLER_FILE = ROOT / "instrument-sampler.js"
SAMPLE_MANIFEST = ROOT / "assets" / "instruments" / "manifest.json"

class InlineScripts(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=False)
        self.current = None
        self.scripts = []
    def handle_starttag(self, tag, attrs):
        if tag.lower() == "script":
            attrs = dict(attrs)
            src = attrs.get("src")
            kind = (attrs.get("type") or "").strip().lower()
            is_js = not kind or kind in ("module", "text/javascript", "application/javascript")
            self.current = {"external": bool(src), "is_js": is_js, "parts": []}
    def handle_data(self, data):
        if self.current is not None:
            self.current["parts"].append(data)
    def handle_endtag(self, tag):
        if tag.lower() == "script" and self.current is not None:
            self.scripts.append(self.current)
            self.current = None

def run_node_check(path):
    result = subprocess.run(["node", "--check", str(path)], text=True, capture_output=True)
    if result.returncode:
        print(result.stderr.strip() or result.stdout.strip())
        raise SystemExit(result.returncode)

def run_runner_inline_node_checks():
    workflow = ROOT / ".github" / "workflows" / "mehran-intelligence-runner.yml"
    lines = workflow.read_text(encoding="utf-8").splitlines()
    starts = [index for index, line in enumerate(lines) if "node --input-type=module <<'NODE'" in line]
    if not starts:
        raise SystemExit("No embedded Node runner scripts were found; refusing a false-green check.")
    with tempfile.TemporaryDirectory() as temp:
        for block_number, start in enumerate(starts, start=1):
            end = next((index for index in range(start + 1, len(lines)) if lines[index].strip() == "NODE"), None)
            if end is None:
                raise SystemExit(f"Runner Node heredoc {block_number} has no closing NODE marker.")
            source = textwrap.dedent("\\n".join(lines[start + 1:end]) + "\\n")
            if not source.strip():
                raise SystemExit(f"Runner Node heredoc {block_number} is empty.")
            candidate = Path(temp) / f"runner-inline-{block_number}.mjs"
            candidate.write_text(source, encoding="utf-8")
            result = subprocess.run(["node", "--check", str(candidate)], text=True, capture_output=True)
            if result.returncode:
                print(f"Embedded Runner JavaScript block {block_number} failed syntax validation:")
                print(result.stderr.strip() or result.stdout.strip())
                raise SystemExit(result.returncode)
    print(f"PASS: syntax checked {len(starts)} embedded Runner JavaScript block(s).")

def main():
    for path in (*HTML_FILES, WORKER_FILE):
        if not path.is_file():
            raise SystemExit(f"Required project file is missing: {path.name}")

    print("1/3 Checking Cloudflare Worker JavaScript syntax...")
    run_node_check(WORKER_FILE)
    run_runner_inline_node_checks()
    for path in (SAMPLER_FILE, SAMPLE_MANIFEST):
        if not path.is_file():
            raise SystemExit(f"Required recorded-instrument asset file is missing: {path.relative_to(ROOT)}")
    run_node_check(SAMPLER_FILE)
    sampler_source = SAMPLER_FILE.read_text(encoding="utf-8")
    if "No real recorded samples are installed" not in sampler_source or "External sample URL blocked" not in sampler_source:
        raise SystemExit("Recorded sampler must reject missing assets and cross-origin sample URLs.")
    if ("function matchingSamples" not in sampler_source
            or "if(exact.length)return exact" not in sampler_source
            or "maxShift=clamp(Math.floor(Number(spec&&spec.maxPitchShiftSemitones)||0),0,2)" not in sampler_source
            or "const pitchCenter=Number.isInteger(selected.pitchKeyCenter)?selected.pitchKeyCenter:selected.rootNote" not in sampler_source
            or "Math.pow(2,(note-pitchCenter+tuneCents/100)/12)" not in sampler_source
            or "Math.pow(2,(note-selected.rootNote)/12)" in sampler_source):
        raise SystemExit("Recorded sampler must prefer exact samples and restrict any neighboring-note mapping to the declared maximum of two semitones.")
    manifest = json.loads(SAMPLE_MANIFEST.read_text(encoding="utf-8"))
    if manifest.get("schemaVersion") != 1 or manifest.get("policy") != "same-origin-only":
        raise SystemExit("Recorded instrument manifest must use schema v1 and same-origin-only sample policy.")
    required_instruments = {"acoustic_grand_piano", "acoustic_guitar_steel", "violin", "cello", "tar", "setar", "santur", "ney", "acoustic_bass", "kalimba"}
    if not required_instruments.issubset(set(manifest.get("instruments", {}))):
        raise SystemExit("Recorded instrument manifest is missing required instrument slots.")

    print("2/3 Parsing app HTML and checking inline JavaScript...")
    checked = 0
    with tempfile.TemporaryDirectory() as temp:
        for html_file in HTML_FILES:
            parser = InlineScripts()
            parser.feed(html_file.read_text(encoding="utf-8"))
            parser.close()
            file_checked = 0
            for index, item in enumerate(parser.scripts, start=1):
                if item["external"] or not item["is_js"]:
                    continue
                source = "".join(item["parts"]).strip()
                if not source:
                    continue
                candidate = Path(temp) / f"{html_file.stem}-inline-script-{index}.js"
                candidate.write_text(source, encoding="utf-8")
                run_node_check(candidate)
                checked += 1
                file_checked += 1
            if file_checked == 0:
                raise SystemExit(f"No inline JavaScript blocks were found in {html_file.name}; refusing a false-green check.")

    print("3/4 Checking Music Studio user-facing safety and workflow controls...")
    studio = (ROOT / "music-studio.html").read_text(encoding="utf-8")
    required_studio_markers = [
        'id="vocalPerformanceGuide"', 'id="patternStudio"', 'instrument-sampler.js', 'window.MEHRAN_SAMPLE_ENGINE', 'Recorded-instrument rendering stopped', 'Synthesizer instruments are disabled.', 'Only recorded drum and percussion banks are allowed.', 'Recorded piano sample engine unavailable; synthetic fallback is disabled.', 'recordedModeMap', 'drumKit:"recorded"', 'value="chords"', 'id="patternChordPanel"', 'id="patternChords"', 'id="patternKey"', 'id="patternScale"', 'id="patternPreset"', 'id="buildChordPreset"', 'function buildChordPreset()', 'majorDegrees', 'minorDegrees', 'function patternChordNotes(', 'Chord Backing', 'pat.mode==="chords"?-4:0', 'pat.mode==="chords"?18', 'pat.mode==="chords"?14', 'valid chords', 'mode==="riser"', 'mode==="impact"', 'mode==="texture"', 'isSub', 'id="loadProjectMelody"', 'function loadProjectMelodyForGuide()', 'Sing ', 'Follow the rhythm', 'seconds.toFixed(2)', 'id="kickSteps"', 'id="snareSteps"', 'id="hatSteps"', 'id="patternMode"', 'id="patternNotes"', 'id="pianoRollGrid"', 'function renderPatternPianoRoll()', 'function setPianoRollNote(event)', 'data-piano-step', 'piano-note-label', 'id="patternTempo"', 'id="patternBars"', 'id="renderPattern"', 'function renderPatternAudio(', 'function generatePatternTrack()', '$("renderPattern").addEventListener("click",()=>{void generatePatternTrack();});', 'function patternWav(', 'Generated WAV added to the mixer', 'id="vocalGuideLine"', 'id="vocalGuideSyllables"', 'id="vocalGuideNotes"', 'id="vocalGuideTempo"', 'id="vocalGuideFeel"', 'id="vocalGuideSubdivision"', 'id="vocalGuideBreath"', 'id="vocalGuideBacking"', 'patternChordNotes(backing[bar%backing.length])', 'vocalGuideBacking', 'id="playVocalGuide"', 'id="stopVocalGuide"', 'id="saveVocalGuide"', 'function playVocalGuide()', 'function saveVocalGuide()', 'function parseGuideNote(', 'Phrase complete', 'id="lyricsEditor"', 'id="lyricsProject"', 'id="saveLyrics"',
        'id="exportLyrics"', 'data-lyric-section="[Chorus]"',
        'id="exportBackup"', 'id="importBackup"', 'id="backupFile"',
        'mehran-music-studio-backup', 'Could not save: browser storage is full or unavailable',
        'Tempo must be between 40 and 220 BPM', 'id="vocalProject"', 'id="singerName"', 'id="vocalRecordingFile"', 'id="importVocalRecording"', 'id="vocalRecordingPreview"', 'id="analyzeRecordingQuality"', 'id="recordingQualityResult"', 'async function analyzeRecordingQuality()', 'Peak headroom looks safe for this recording.', 'Clipped samples', 'Silent 100ms blocks', 'Original recording was not changed.', 'analyzeRecordingQuality();', 'async function importVocalRecording(file)', 'Vocal recording imported and saved on this device.', 'MAX_AUDIO_BYTES',
        'id="addSinger"', 'id="vocalCast"', 'data-remove-singer', 'Up to 8 singer profiles per project',
        'singers:Array.isArray(p.singers)',
        'id="singerParts"', 'id="cancelSingerEdit"', 'data-edit-singer',
        'parts:typeof v.parts==="string"', 'Browser storage could not save the imported projects. Existing drafts were preserved.',
        'id="mixProject"', 'data-track-start-offset', 'step="0.01"', '10 ms steps', 'timelineDelay', 'startOffset', 'Fine alignment · 10 ms steps on the mix timeline', 'data-track-trim-start', 'data-track-trim-end', 'data-track-waveform', 'data-waveform-zoom', 'data-waveform-zoom-value', 'data-waveform-viewport', 'data-waveform-ruler', 'data-waveform-select-retained', 'data-waveform-split-selection', 'async function splitTrackAtSelection(', 'three independently editable clips created', 'data-waveform-selection-start', 'data-waveform-selection-end', 'data-waveform-preview-play', 'data-waveform-preview-stop', 'data-waveform-preview-loop', 'waveformAuditionLoops', 'Looping selected range', 'data-waveform-preview-clear', 'trackWaveformSelections', 'waveformAuditionEnds', 'Selection preview finished.', 'function drawTrackWaveformRuler(', 'drawTrackWaveformRuler(ruler,track.id)', 'trackWaveformZoom', 'value*100', 'function decodeTrackWaveform(', 'function paintTrackWaveform(', 'playheadTime', 'dataset.playheadTime', 'function attachTrackWaveform(', 'hydrateTrackWaveform(record.blob', 'trackWaveformPeaks.clear()', 'waveformReady', 'function getTrackTrimRange(', 'trimStart', 'trimEnd', 'effectiveDuration', 'ensurePlayerMetadata', 'data-track-fade-in', 'data-track-fade-out', 'function scheduleTrackFadeEnvelope(', 'requestedIn', 'requestedOut', 'outStart=length-outTime', 'fadeGain', 'fadeIn', 'fadeOut', 'per-track start offset affect playback and WAV export', 'source.start(startOffset,trim.trimStart,trim.effectiveDuration)', 'id="trackName"', 'id="trackType"', 'id="trackNotes"',
        'id="addTrack"', 'id="mixTracks"', 'id="exportMixPlan"', 'id="addSingerTracks"', 'sourceSingerId', 'function addSingerTracks()', 'tracks:Array.isArray(p.tracks)',
        'data-track-gain', 'data-track-pan', 'data-track-mute', 'data-track-delete', 'data-track-vocal-polish', 'vocalHighpass', 'vocalSibilance', 'function fftRadix2(', 'function estimatePitchYin(', 'async function analyzeVocalPitch()', 'YIN confidence score', 'not a guarantee of note accuracy', 'trackerScore', 'id="pitchTrack"', 'id="pitchDuration"', 'id="pitchKey"', 'id="pitchScale"', 'id="pitchStrength"', 'function pitchScaleTarget(', "pitchScaleTarget(median(local),root,scale)", 'function phaseVocoderShiftSamples(', 'function applyVocalPitchCorrection(', 'id="stemPreviewPanel"', 'id="stemPreviewAudio"', 'id="stemPreviewOriginal"', 'id="stemPreviewCorrected"', 'id="previewStem"', 'id="downloadStem"', 'function clearStemPreview()', 'renderSelectedStem(download=true)', 'Original recording · unchanged source', 'Preview rendered locally', 'id="stemPitchCorrection"', 'id="stemPitchKey"', 'id="stemPitchScale"', 'id="stemPitchStrength"', 'id="stemPitchTolerance"', 'id="stemPitchToleranceValue"', 'Formants are not preserved yet', 'Phone recording guide for a cleaner vocal', '15–20 cm from your mouth', 'Wear headphones for the backing track', 'Record the vocal dry', 'Compare the A/B preview before downloading',
        "fade=Math.max(32,Math.floor(rate*0.035))",
        "mix=0.5-0.5*Math.cos(Math.PI*edge)", 'toleranceCents', 'softenedShift', 'id="stemPitchStrengthValue"', 'Pitch correction is available for Lead Vocal tracks only.', 'Correction map ·', 'non-destructive correction plan only', 'id="pitchContour"', 'Pitch contour: each point', 'id="analyzePitch"', 'function captureNoiseProfile(', 'function applySpectralNoiseReduction(', 'data-noise-learn', 'data-noise-strength', 'vocalSibilance.frequency.value=6500', 'vocalSibilance.gain.value=vocalOn?-1.8:0', 'vocalAir.connect(vocalSibilance)', 'vocalPresence', 'vocalCompressor.threshold.value=vocalOn?-20:0', 'data-track-meter-fill', 'data-track-meter-value', 'trackAnalyser', 'trackMeterSamples',
        'up to 32 planned tracks', 'id="playMix"', 'id="stopMix"', 'AudioContext||window.webkitAudioContext', 'createMediaElementSource(player)', 'createStereoPanner()', 'function applyTrackAudioSettings(', 'async function playMix()', 'function stopMix()', 'id="masterLevel"', 'id="masterLow"', 'id="masterMid"', 'id="masterHigh"', 'function setupMasterChain()', 'createBiquadFilter()', 'function updateMasterSetting(', 'source.connect(timelineDelay);timelineDelay.connect(gain)', 'pan.connect(fadeGain);fadeGain.connect(trackAnalyser)', 'fadeGain.connect(trackAnalyser)', 'id="masterCompressor"', 'createDynamicsCompressor()', 'masterCompressorNode.threshold', 'masterSettings.compressor', 'masterMeter', 'masterLimiterNode', 'masterLimiterNode.threshold.value=Math.max(-3,Math.min(-0.3,Number(masterSettings.limiterCeiling)||-1))', 'data-track-delay', 'delaySend.gain.setTargetAtTime', 'delay.connect(feedback)', 'function applyTrackAudioSettings(', 'id="masterCompressor"', 'createDynamicsCompressor()', 'masterCompressorNode.threshold', 'masterSettings.compressor'
    ]
    missing = [marker for marker in required_studio_markers if marker not in studio]
    if missing:
        raise SystemExit("Music Studio safety/workflow markers missing: " + ", ".join(missing))
    if 'if(!save()){projects.pop();return;}' not in studio:
        raise SystemExit("Music Studio must not report a new project saved when local storage fails.")
    if 'if(!save()){Object.assign(p,previous);return;}' not in studio:
        raise SystemExit("Music Studio must restore the prior project when an update cannot be saved.")
    if 'if(!save()){Object.assign(p,previous);$("lyricsSaveState").textContent="Save failed";return;}' not in studio:
        raise SystemExit("Lyrics Lab must report storage failure and restore unsaved project data.")
    if 'function addSinger()' not in studio or 'if(!existing&&p.singers.length>=8)' not in studio:
        raise SystemExit("Vocal Lab must validate singer profiles and enforce the 8-singer project limit.")
    if 'if(!save()){if(existing)Object.assign(existing,previous);else p.singers.pop();p.tracks=previousTracks;p.updated=previousUpdated;return;}' not in studio:
        raise SystemExit("Vocal Lab must roll back singer and linked-track changes when local storage fails.")
    if 'const linked=p.tracks.find(t=>t.sourceSingerId===singer.id)' not in studio or 'linked.name=singer.name' not in studio:
        raise SystemExit("Editing a singer must synchronize its linked planned vocal track.")
    if 'delete track.sourceSingerId' not in studio or 'kept as an independent track' not in studio:
        raise SystemExit("Removing a singer must preserve its planned track without a dangling profile link.")
    if 'function editSinger(index)' not in studio or 'function cancelSingerEdit()' not in studio or 'data-edit-singer' not in studio:
        raise SystemExit("Vocal Lab must support editing and cancelling singer profiles.")
    if 'const previousProjects=projects;projects=projects.concat(incoming);if(!save())' not in studio:
        raise SystemExit("Backup restore must be transactional when browser storage is full.")
    if 'function addTrack()' not in studio or 'p.tracks.length>=32' not in studio or 'function exportMixPlan()' not in studio:
        raise SystemExit("Arrangement & Mix Planner must support bounded track planning and export.")
    if 'function addSingerTracks()' not in studio or 'sourceSingerId' not in studio:
        raise SystemExit("Vocal Lab singer profiles must be linkable to planned vocal tracks.")
    if 'Local multitrack playback mixer' not in studio or 'id="playMix"' not in studio or 'id="stopMix"' not in studio:
        raise SystemExit("Music Studio must expose the local multitrack playback transport.")
    required_local_audio_markers = [
        'id="trackAudioFile"', 'indexedDB.open(AUDIO_DB,1)',
        'MAX_AUDIO_BYTES=100*1024*1024', 'function storeTrackAudio(',
        'function readTrackAudio(', 'data-track-audio-player',
        'Exported WAV is downloaded to your device.',
        'The file is not being uploaded', 'restoreTrackAudioAsset(key,previousAudio)',
        'data-track-audio-download', 'async function downloadTrackAudio(',
        'id="renderWav"', 'id="renderWavStatus"', 'async function renderWavExport()', 'id="stemTrack"', 'id="exportStem"', 'id="stemExportStatus"', 'function updateStemTrackOptions()', 'async function renderSelectedStem(download=true)', 'The stem, start offset and calculated effect tail must fit within the 120-second stem export limit.', 'WAV_EXPORT_MAX_SECONDS=240', 'tailSeconds=Math.max(...decoded.map(item=>getTrackFxTailSeconds(item.track)))', 'duration+tailSeconds', 'The mix plus its calculated effect tail must fit within the 240-second export limit.', 'source.connect(gain)', 'function writeWav16(', 'function makeDriveCurve(amount)', 'data-track-filter=', 'data-track-cutoff=', 'data-track-drive=', 'data-track-reverb=', 'data-track-delay-time=', 'data-track-feedback=', 'max="30" step="1" value=', 'createReverbImpulse(', 'nodes.reverbWet.gain.setTargetAtTime', 'nodes.delay.delayTime.setTargetAtTime', 'nodes.feedback.gain.setTargetAtTime', 'Number(fx.delayTime)||280', 'Math.min(0.45,(Number(fx.delayTime)||280)/1000)', 'Number(fx.feedback??28)', 'Math.min(0.3,Number(fx.feedback??28)/100)', 'createWaveShaper()', 'createBiquadFilter()', 'function createReverbImpulse(', 'createConvolver()', 'reverbWet.gain.setTargetAtTime', 'WAV_EXPORT_MAX_TRACKS=8', 'WAV_EXPORT_MAX_SECONDS=240', 'WAV_EXPORT_MAX_COMPRESSED_BYTES=40*1024*1024', 'WAV_EXPORT_MEMORY_BUDGET=110*1024*1024', 'OfflineAudioContext', 'createStereoPanner()',
        'async function deleteProjectAudioAssets('
    ]
    missing = [marker for marker in required_local_audio_markers if marker not in studio]
    if missing:
        raise SystemExit("Music Studio local audio storage/preview safeguards missing: " + ", ".join(missing))
    for marker in [r'split(/\s+/)', r'/^\d{2,3}$/', r'endsWith("\n")', r'section+"\n"']:
        if marker not in studio:
            raise SystemExit("Music Studio lyric/tempo input handling is missing: " + marker)



    studio = (ROOT / "music-studio.html").read_text(encoding="utf-8")
    for marker in ['id="patternVelocity"', 'id="patternGate"', 'patternVelocityValue', 'patternGateValue', 'patternMidiName', 'Array.from({length:37}', 'velocityByStep', 'gateByStep', 'step*length*gate', 'id="patternNoteLength"', 'noteEvents', 'lengthSteps', 'id="patternEditBar"', 'selectedPatternBar', 'absoluteStep=bar*16+i', 'Math.max(0,Math.min(1087,Math.round(start.tick*4/division)))', 'function renderArrangementTimeline()', 'function addArrangementSection()', 'data-arrangement-tracks', 'id="applyPatternNoteLength"', 'function applySelectedPatternNoteLength()', 'item.lengthSteps=length', 'item.trackIds', 'id="exportArrangement"', 'id="arrangementExportStatus"', 'async function renderArrangedSongAudio(preview=false)', 'id="previewArrangement"', 'id="stopArrangementPreview"', 'function stopArrangementPreview()', 'section.trackIds', 'sectionStart', 'track placements', 'The arranged song exceeds the 240-second export limit.', 'Number(item.track.startOffset)||0', 'scheduleTrackFadeEnvelope(fadeGain.gain,offline,available,track.fadeIn,track.fadeOut,startTime)', 'makeDriveCurve(fx.drive)', 'scheduleNoiseGate(gateGain,renderBuffer', 'fx.vocalPolish', 'createReverbImpulse(offline)', 'fx.chorusDepth', 'fx.delayTime', 'source.start(startTime,item.trim.trimStart,available)', 'id="arrangementStudio"', 'data-arrangement-remove', 'data-arrangement-move', 'data-arrangement-index', 'value="live_piano"', 'value="live_guitar"', 'id="drumKit"', 'id="openHatSteps"', 'id="clapSteps"', 'id="tomSteps"', 'id="percSteps"', 'openHat', 'kit==="lofi"', 'id="exportPatternMidi"', 'id="importPatternMidi"', 'id="lyricFlowPanel"', 'function analyzeLyricFlow()', 'openHatSteps', '["kick","snare","hat","openHat","clap","tom","perc"]', 'function exportPatternMIDI()', 'function importPatternMIDI(file)', 'MThd', 'midiVLQ']:
        if marker not in studio:
            raise SystemExit("Music Studio note velocity/gate controls are missing: " + marker)

    print("3/4 Checking SOCIAL account deletion and re-authentication controls...")
    app = (ROOT / "index.html").read_text(encoding="utf-8")
    required_social_deletion_markers = [
        'id="socialDeletePassword"', 'id="socialDeleteAccountBtn"',
        'Permanently delete my account', 'socialFirebaseSignOut',
        'fetch(SOCIAL_API+"/account"'
    ]
    missing = [marker for marker in required_social_deletion_markers if marker not in app]
    if missing:
        raise SystemExit("SOCIAL account deletion UI markers missing: " + ", ".join(missing))
    worker = (ROOT / "worker.js").read_text(encoding="utf-8")
    if "rapidfileRequest(env, `/files/${encodeURIComponent(upload.id)}`, { method: \"DELETE\" })" not in worker:
        raise SystemExit("SOCIAL account deletion must remove uploaded files from external storage.")
    if "DELETE FROM social_users WHERE id=?" not in worker or "identity.localId === row.firebase_uid" not in worker or "accounts:signInWithPassword" not in worker or "accounts:lookup" not in worker or "Account data cleanup could not be completed" not in worker or "identitytoolkit.googleapis.com/v1/accounts:delete" not in worker:
        raise SystemExit("SOCIAL account deletion must remove the user row only after provider re-authentication.")

    if "async function socialRotateBotToken" not in worker or "UPDATE social_bots SET token_hash=? WHERE id=? AND owner_id=? AND is_active=1" not in worker or "DELETE FROM social_bots WHERE id=? AND owner_id=?" not in worker:
        raise SystemExit("SOCIAL bot owners must be able to rotate and revoke their own bot credentials.")
    if '"social-bot-create"' not in worker or '"social-bot-rotate"' not in worker or '>= 25' not in worker:
        raise SystemExit("SOCIAL bot registration and token rotation must be rate-limited and capped per owner.")
    if "isConversationMember(env, call.conversation_id, user.id)" not in worker or "isConversationMember(env, call.conversation_id, toUserId)" not in worker:
        raise SystemExit("SOCIAL call signaling must reject participants removed from a conversation.")
    for marker in ['data-bot-rotate', 'data-bot-delete', 'socialRotateBot', 'socialDeleteBot']:
        if marker not in app:
            raise SystemExit("SOCIAL bot credential controls are missing: " + marker)

    print("3/4 Checking the self-hosted Music Studio control-plane Python syntax...")
    import py_compile
    py_compile.compile(str(ENGINE_FILE), doraise=True)

    print("4/5 Running local Music Studio control-plane regression tests...")
    test_result = subprocess.run(
        [sys.executable, "-m", "unittest", "engine.test_server", "-v"],
        cwd=ROOT,
        text=True,
    )
    if test_result.returncode:
        raise SystemExit(test_result.returncode)

    print(f"5/5 Passed: Worker syntax + {checked} inline JavaScript block(s) across {len(HTML_FILES)} HTML app(s), local engine syntax, and Music Studio regression tests.")
    print("Note: these checks do not replace live Pi Browser, database, or security integration tests.")

if __name__ == "__main__":
    main()
