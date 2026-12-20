// Helm's Windows speech helper. Uses the recogniser built into Windows (System.Speech),
// restricted to the list of command phrases it is given. Everything stays on this PC.
//
// Commands on stdin, one per line:
//   GRAMMAR <file>   load phrases (one per line, UTF-8)
//   LISTEN <ms>      listen once on the default microphone, give up after <ms> of silence
//   WAV <file>       recognise once from a .wav file (used by the checks)
//   CANCEL           stop listening
//   QUIT
// Events on stdout, one JSON object per line.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Speech.Recognition;
using System.Text;

static class HelmVoice
{
    static readonly object Gate = new object();
    static SpeechRecognitionEngine engine;
    static bool busy;
    static bool gotResult;
    static bool cancelled;
    static int lastLevel = -1;

    static string Esc(string s)
    {
        var sb = new StringBuilder();
        foreach (char c in s ?? "")
        {
            if (c == '"' || c == '\\') sb.Append('\\').Append(c);
            else if (c < ' ') sb.Append(' ');
            else sb.Append(c);
        }
        return sb.ToString();
    }

    static void Emit(string type, string extra)
    {
        lock (Gate)
        {
            Console.Out.WriteLine("{\"type\":\"" + type + "\"" + (extra == null ? "" : "," + extra) + "}");
            Console.Out.Flush();
        }
    }

    static string Num(double d) { return d.ToString("0.###", CultureInfo.InvariantCulture); }

    static int Main()
    {
        Console.OutputEncoding = new UTF8Encoding(false);
        try
        {
            RecognizerInfo pick = null;
            foreach (RecognizerInfo r in SpeechRecognitionEngine.InstalledRecognizers())
            {
                if (pick == null || r.Culture.Name == CultureInfo.CurrentUICulture.Name) pick = r;
            }
            if (pick == null) { Emit("error", "\"message\":\"No Windows speech recogniser is installed\",\"fatal\":true"); return 2; }
            engine = new SpeechRecognitionEngine(pick);
            engine.SpeechRecognized += delegate(object s, SpeechRecognizedEventArgs e)
            {
                gotResult = true;
                Emit("result", "\"text\":\"" + Esc(e.Result.Text) + "\",\"confidence\":" + Num(e.Result.Confidence));
            };
            engine.SpeechRecognitionRejected += delegate(object s, SpeechRecognitionRejectedEventArgs e)
            {
                gotResult = true;
                string best = ""; double conf = 0;
                foreach (RecognizedPhrase p in e.Result.Alternates) { if (p.Confidence >= conf) { conf = p.Confidence; best = p.Text; } }
                Emit("rejected", "\"text\":\"" + Esc(best) + "\",\"confidence\":" + Num(conf));
            };
            engine.AudioLevelUpdated += delegate(object s, AudioLevelUpdatedEventArgs e)
            {
                if (e.AudioLevel == lastLevel) return;
                lastLevel = e.AudioLevel;
                Emit("level", "\"value\":" + e.AudioLevel);
            };
            engine.RecognizeCompleted += delegate(object s, RecognizeCompletedEventArgs e)
            {
                if (e.Error != null) Emit("error", "\"message\":\"" + Esc(e.Error.Message) + "\"");
                else if (cancelled || e.Cancelled) Emit("cancelled", null);
                else if (!gotResult) Emit("timeout", null);
                busy = false;
                Emit("done", null);
            };
            engine.EndSilenceTimeout = TimeSpan.FromMilliseconds(400);
            engine.EndSilenceTimeoutAmbiguous = TimeSpan.FromMilliseconds(600);
            Emit("started", "\"recognizer\":\"" + Esc(pick.Culture.Name) + "\"");
        }
        catch (Exception ex)
        {
            Emit("error", "\"message\":\"" + Esc(ex.Message) + "\",\"fatal\":true");
            return 2;
        }

        string line;
        while ((line = Console.In.ReadLine()) != null)
        {
            line = line.Trim();
            if (line.Length == 0) continue;
            int sp = line.IndexOf(' ');
            string cmd = (sp < 0 ? line : line.Substring(0, sp)).ToUpperInvariant();
            string arg = sp < 0 ? "" : line.Substring(sp + 1).Trim();
            try
            {
                if (cmd == "QUIT") break;
                if (cmd == "CANCEL") { if (busy) { cancelled = true; engine.RecognizeAsyncCancel(); } continue; }
                if (busy) { Emit("error", "\"message\":\"Still listening\""); continue; }
                if (cmd == "GRAMMAR")
                {
                    var phrases = new List<string>();
                    foreach (string p in File.ReadAllLines(arg, Encoding.UTF8)) { if (p.Trim().Length > 0) phrases.Add(p.Trim()); }
                    engine.UnloadAllGrammars();
                    if (phrases.Count > 0)
                    {
                        var gb = new GrammarBuilder(new Choices(phrases.ToArray()));
                        gb.Culture = engine.RecognizerInfo.Culture;
                        engine.LoadGrammar(new Grammar(gb));
                    }
                    Emit("ready", "\"phrases\":" + phrases.Count);
                }
                else if (cmd == "LISTEN" || cmd == "WAV")
                {
                    if (engine.Grammars.Count == 0) { Emit("error", "\"message\":\"No phrases loaded\""); Emit("done", null); continue; }
                    int ms = 6000;
                    if (cmd == "LISTEN") { int.TryParse(arg, out ms); if (ms < 1000) ms = 6000; engine.SetInputToDefaultAudioDevice(); }
                    else engine.SetInputToWaveFile(arg);
                    engine.InitialSilenceTimeout = TimeSpan.FromMilliseconds(ms);
                    engine.BabbleTimeout = TimeSpan.FromMilliseconds(ms);
                    gotResult = false; cancelled = false; lastLevel = -1; busy = true;
                    Emit("listening", null);
                    engine.RecognizeAsync(RecognizeMode.Single);
                }
            }
            catch (Exception ex)
            {
                busy = false;
                Emit("error", "\"message\":\"" + Esc(ex.Message) + "\"");
                Emit("done", null);
            }
        }
        try { engine.RecognizeAsyncCancel(); engine.Dispose(); } catch (Exception) { }
        return 0;
    }
}
