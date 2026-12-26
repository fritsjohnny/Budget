package com.budget.app;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioTrack;
import android.os.StatFs;
import com.budget.app.neural.PortugueseSpeech;
import com.getcapacitor.*;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.budget.app.neural.NeuralSynth;
import java.io.*;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.*;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

@CapacitorPlugin(name = "BudgetNeuralVoice")
public class BudgetNeuralVoicePlugin extends Plugin {
  private static final String REV = "3cadd1ee6394adea1bd021217a0e650ede09a323";
  private static final String BASE = "https://huggingface.co/Supertone/supertonic-3/resolve/" + REV + "/";
  private static final String[] FILES = {
    "onnx/duration_predictor.onnx", "onnx/text_encoder.onnx",
    "onnx/vector_estimator.onnx", "onnx/vocoder.onnx",
    "onnx/tts.json", "onnx/unicode_indexer.json",
    "voice_styles/F1.json", "voice_styles/F2.json", "voice_styles/M1.json", "voice_styles/M2.json",
    "LICENSE"
  };
  private static final String[] HASHES = {
    "c3eb91414d5ff8a7a239b7fe9e34e7e2bf8a8140d8375ffb14718b1c639325db",
    "c7befd5ea8c3119769e8a6c1486c4edc6a3bc8365c67621c881bbb774b9902ff",
    "883ac868ea0275ef0e991524dc64f16b3c0376efd7c320af6b53f5b780d7c61c",
    "085de76dd8e8d5836d6ca66826601f615939218f90e519f70ee8a36ed2a4c4ba",
    "42078d3aef1cd43ab43021f3c54f47d2d75ceb4e75f627f118890128b06a0d09",
    "9bf7346e43883a81f8645c81224f786d43c5b57f3641f6e7671a7d6c493cb24f",
    "bbdec6ee00231c2c742ad05483df5334cab3b52fda3ba38e6a07059c4563dbc2",
    "7c722c6a72707b1a77f035d67f0d1351ba187738e06f7683e8c72b1df3477fc6",
    "e35604687f5d23694b8e91593a93eec0e4eca6c0b02bb8ed69139ab2ea6b0a5b",
    "b76cbf62bac707c710cf0ae5aba5e31eea1a6339a9734bfae33ab98499534a50",
    "0d944a9110fed9a9602d60e0423a272903e7bd21ab060490774efc77c2275e9f"
  };
  private static final long TOTAL = 400000000L;
  private static final String[] VOICES = {"F1", "F2", "M1", "M2"};
  private final ExecutorService worker = Executors.newSingleThreadExecutor();
  private final AtomicBoolean installing = new AtomicBoolean();
  private final AtomicBoolean cancelled = new AtomicBoolean();
  private final AtomicLong request = new AtomicLong();
  private volatile AudioTrack track;
  private NeuralSynth engine;

  private File base() { return new File(getContext().getNoBackupFilesDir(), "budget-neural-voice"); }
  private File installed() { return new File(base(), "supertonic3"); }
  private File staging() { return new File(base(), "supertonic3-partial"); }
  private boolean ready() { return new File(installed(), ".verified-" + REV).isFile(); }
  private String voice() {
    String v = getContext().getSharedPreferences("budget_neural_voice", Context.MODE_PRIVATE).getString("voice", "F1");
    return Arrays.asList(VOICES).contains(v) ? v : "F1";
  }
  private static String hex(byte[] bytes) {
    StringBuilder s = new StringBuilder();
    for (byte b : bytes) s.append(String.format(Locale.US, "%02x", b & 255));
    return s.toString();
  }
  private static String digest(File file) throws Exception {
    MessageDigest md = MessageDigest.getInstance("SHA-256");
    try (InputStream in = new FileInputStream(file)) {
      byte[] b = new byte[65536]; int n;
      while ((n = in.read(b)) != -1) md.update(b, 0, n);
    }
    return hex(md.digest());
  }
  private void progress(long bytes, String state) {
    JSObject o = new JSObject(); o.put("bytes", bytes); o.put("total", TOTAL); o.put("state", state);
    notifyListeners("downloadProgress", o);
  }
  private void speechState(String id, String state) {
    JSObject o = new JSObject(); o.put("utteranceId", id); o.put("state", state);
    notifyListeners("speechState", o);
  }
  @PluginMethod public void status(PluginCall call) {
    JSObject o = new JSObject(); o.put("installed", ready()); o.put("downloading", installing.get());
    o.put("revision", REV); o.put("approxBytes", TOTAL); o.put("selectedVoice", voice());
    call.resolve(o);
  }
  @PluginMethod public void listVoices(PluginCall call) {
    JSObject o = new JSObject(); JSArray list = new JSArray();
    if (ready()) for (int i = 0; i < VOICES.length; i++) {
      JSObject v = new JSObject(); v.put("name", VOICES[i]); v.put("label", "Voz neural " + (i + 1));
      v.put("language", "pt"); v.put("installed", true); list.put(v);
    }
    o.put("voices", list); o.put("selectedVoice", voice()); call.resolve(o);
  }
  @PluginMethod public void setVoice(PluginCall call) {
    String v = call.getString("name", "");
    if (!ready() || !Arrays.asList(VOICES).contains(v)) { call.reject("Voz neural indisponível."); return; }
    getContext().getSharedPreferences("budget_neural_voice", Context.MODE_PRIVATE).edit().putString("voice", v).apply();
    call.resolve();
  }
  @PluginMethod public void install(PluginCall call) {
    // The UI must obtain explicit consent before invoking this method.
    if (!Boolean.TRUE.equals(call.getBoolean("consent"))) { call.reject("Consentimento necessário."); return; }
    if (!installing.compareAndSet(false, true)) { call.reject("Download em andamento."); return; }
    cancelled.set(false);
    worker.execute(() -> {
      try {
        if (ready()) { call.resolve(); return; }
        File dir = staging(); dir.mkdirs();
        if (new StatFs(base().getAbsolutePath()).getAvailableBytes() < TOTAL) throw new IOException("Espaço insuficiente.");
        long bytes = 0;
        for (int i = 0; i < FILES.length; i++) {
          if (cancelled.get()) throw new InterruptedIOException();
          File target = new File(dir, FILES[i]); target.getParentFile().mkdirs();
          if (target.isFile() && HASHES[i].equals(digest(target))) { bytes += target.length(); continue; }
          File part = new File(target.getParentFile(), target.getName() + ".part");
          HttpURLConnection c = (HttpURLConnection) new URL(BASE + FILES[i]).openConnection();
          c.setConnectTimeout(30000); c.setReadTimeout(60000);
          try {
            int code = c.getResponseCode();
            if (code != 200) throw new IOException("HTTP " + code);
            try (InputStream in = c.getInputStream(); FileOutputStream out = new FileOutputStream(part)) {
              byte[] b = new byte[65536]; int n;
              while ((n = in.read(b)) != -1) {
                if (cancelled.get()) throw new InterruptedIOException();
                out.write(b, 0, n); bytes += n; progress(bytes, "downloading");
              }
            }
            if (!HASHES[i].equals(digest(part))) throw new IOException("Verificação SHA-256 falhou.");
            if (target.exists() && !target.delete()) throw new IOException("Falha no arquivo parcial.");
            if (!part.renameTo(target)) throw new IOException("Falha ao salvar arquivo.");
          } finally { c.disconnect(); if (part.exists()) part.delete(); }
        }
        if (cancelled.get()) throw new InterruptedIOException();
        new File(dir, ".verified-" + REV).createNewFile();
        if (installed().exists()) throw new IOException("Instalação existente.");
        if (!dir.renameTo(installed())) throw new IOException("Falha ao ativar modelo.");
        progress(bytes, "installed"); call.resolve();
      } catch (InterruptedIOException e) { progress(0, "cancelled"); call.reject("Download cancelado."); }
        catch (Exception e) { progress(0, "error"); call.reject(e instanceof IOException ? e.getMessage() : "Falha no download."); }
      finally { installing.set(false); }
    });
  }
  @PluginMethod public void cancelInstall(PluginCall call) { cancelled.set(true); call.resolve(); }
  private void deleteTree(File root) throws IOException {
    File safe = root.getCanonicalFile(), parent = base().getCanonicalFile();
    if (!safe.getParentFile().equals(parent) || !(safe.getName().equals("supertonic3") || safe.getName().equals("supertonic3-partial")))
      throw new IOException("Caminho inválido.");
    deleteChildren(safe, safe);
  }
  private void deleteChildren(File file, File root) throws IOException {
    if (!file.getCanonicalFile().toPath().startsWith(root.getCanonicalFile().toPath())) throw new IOException("Caminho inválido.");
    if (file.isDirectory()) {
      File[] children = file.listFiles();
      if (children == null) throw new IOException("Falha ao listar arquivos.");
      for (File child : children) deleteChildren(child, root);
    }
    if (file.exists() && !file.delete()) throw new IOException("Falha ao remover arquivo.");
  }
  @PluginMethod public void remove(PluginCall call) {
    if (!Boolean.TRUE.equals(call.getBoolean("confirm")) || installing.get()) { call.reject("Remoção indisponível."); return; }
    request.incrementAndGet(); stopTrack();
    worker.execute(() -> {
      try { closeEngine(); deleteTree(installed()); deleteTree(staging()); call.resolve(); }
      catch (Exception e) { call.reject("Falha ao remover modelo."); }
    });
  }
  private synchronized void stopTrack() {
    AudioTrack t = track;
    if (t != null) try { t.pause(); t.flush(); } catch (IllegalStateException ignored) {}
  }
  @PluginMethod public void stopSpeech(PluginCall call) { request.incrementAndGet(); stopTrack(); call.resolve(); }
  // Split at whitespace without dropping punctuation or separating decimal amounts.
  private static List<String> speechChunks(String text) {
    List<String> result = new ArrayList<>();
    int start = 0;
    while (start < text.length()) {
      int end = Math.min(start + 180, text.length());
      if (end < text.length()) {
        int boundary = end;
        while (boundary > start && !Character.isWhitespace(text.charAt(boundary))) boundary--;
        if (boundary > start) end = boundary;
        else if (Character.isHighSurrogate(text.charAt(end - 1))) end--;
      }
      result.add(text.substring(start, end).trim());
      start = end;
      while (start < text.length() && Character.isWhitespace(text.charAt(start))) start++;
    }
    return result;
  }
  @PluginMethod public void speak(PluginCall call) {
    String text = call.getString("text", "").trim();
    String id = call.getString("utteranceId", UUID.randomUUID().toString());
    if (!ready() || installing.get() || text.isEmpty() || text.length() > 20000 || id.length() > 128) {
      call.reject("Voz neural indisponível ou texto inválido."); return;
    }
    long token = request.incrementAndGet(); stopTrack();
    String selected = voice();
    worker.execute(() -> {
      AudioTrack local = null;
      try {
        if (token != request.get()) { speechState(id, "stopped"); return; }
        if (engine == null) engine = new NeuralSynth(installed());
        engine.select(selected);
        boolean started = false;
        for (String chunk : speechChunks(PortugueseSpeech.normalize(text))) {
          if (token != request.get()) break;
          float[] audio = engine.generate(chunk);
          if (token != request.get()) break;
          if (local == null) {
            int rate = engine.sampleRate();
            int min = AudioTrack.getMinBufferSize(rate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_FLOAT);
            local = new AudioTrack.Builder()
              .setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
              .setAudioFormat(new AudioFormat.Builder().setSampleRate(rate).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).setEncoding(AudioFormat.ENCODING_PCM_FLOAT).build())
              .setBufferSizeInBytes(Math.max(min, 8192)).setTransferMode(AudioTrack.MODE_STREAM).build();
            synchronized (this) { track = local; }
            local.play();
          }
          if (!started) { speechState(id, "started"); started = true; }
          int offset = 0;
          while (offset < audio.length && token == request.get()) {
            int n = local.write(audio, offset, Math.min(2048, audio.length - offset), AudioTrack.WRITE_BLOCKING);
            if (n < 0) throw new IOException("Falha de áudio.");
            offset += n;
          }
        }
        // Wait for queued audio to finish before reporting completion.
        if (local != null && token == request.get()) {
          int before = -1, stable = 0;
          while (token == request.get() && stable < 8) {
            int pos = local.getPlaybackHeadPosition();
            stable = pos == before ? stable + 1 : 0; before = pos; Thread.sleep(50);
          }
        }
        speechState(id, token == request.get() ? "done" : "stopped");
      } catch (Throwable e) {
        speechState(id, token == request.get() ? "error" : "stopped");
        closeEngine();
      } finally {
        synchronized (this) { if (track == local) track = null; }
        if (local != null) { try { local.stop(); } catch (IllegalStateException ignored) {} local.release(); }
      }
    });
    JSObject o = new JSObject(); o.put("utteranceId", id); call.resolve(o);
  }
  private void closeEngine() { if (engine != null) { engine.close(); engine = null; } }
  @Override protected void handleOnDestroy() {
    cancelled.set(true); request.incrementAndGet(); stopTrack();
    worker.execute(this::closeEngine); worker.shutdown();
    super.handleOnDestroy();
  }

}
