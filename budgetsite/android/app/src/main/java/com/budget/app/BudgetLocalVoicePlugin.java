package com.budget.app;

import android.Manifest;
import android.content.Intent;
import android.content.Context;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.speech.tts.TextToSpeech;
import android.speech.tts.Voice;
import android.speech.tts.UtteranceProgressListener;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.ArrayList;
import java.util.Locale;
import java.util.Comparator;
import java.util.List;
import java.util.UUID;
import java.util.function.Consumer;
import java.util.concurrent.atomic.AtomicLong;

@CapacitorPlugin(name = "BudgetLocalVoice", permissions = {
  @Permission(alias = "microphone", strings = { Manifest.permission.RECORD_AUDIO })
})
public class BudgetLocalVoicePlugin extends Plugin {
  private SpeechRecognizer recognizer;
  private TextToSpeech speech;
  private boolean speechReady;
  private boolean speechInitializing;
  private String speakingId;
  private String speechToken;
  private List<String> speechChunks = new ArrayList<>();
  private int speechChunkIndex;
  private final AtomicLong speechRequest = new AtomicLong();
  private final List<PluginCall> speechWaiters = new ArrayList<>();
  private final List<Consumer<PluginCall>> speechActions = new ArrayList<>();
  private static final String VOICE_PREFS = "budget_ai_voice";
  private static final String VOICE_KEY = "offline_voice";
  private PluginCall listening;

  private boolean availableLocally() {
    return Build.VERSION.SDK_INT >= 31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(getContext());
  }

  @PluginMethod
  public void available(PluginCall call) {
    JSObject result = new JSObject();
    result.put("available", availableLocally());
    call.resolve(result);
  }

  @PluginMethod
  public void listen(PluginCall call) {
    if (!availableLocally()) { call.reject("Reconhecimento local indisponível."); return; }
    if (getPermissionState("microphone") != PermissionState.GRANTED) {
      requestPermissionForAlias("microphone", call, "permissionResult");
      return;
    }
    startListening(call);
  }

  @PermissionCallback
  private void permissionResult(PluginCall call) {
    if (getPermissionState("microphone") != PermissionState.GRANTED) { call.reject("Microfone não autorizado."); return; }
    startListening(call);
  }

  private void startListening(PluginCall call) {
    getActivity().runOnUiThread(() -> {
      if (Build.VERSION.SDK_INT < 31 || listening != null) { call.reject("Voz indisponível."); return; }
      try {
        listening = call;
        recognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(getContext());
        recognizer.setRecognitionListener(new RecognitionListener() {
          public void onReadyForSpeech(Bundle b) {}
          public void onBeginningOfSpeech() {}
          public void onRmsChanged(float v) {}
          public void onBufferReceived(byte[] b) {}
          public void onEndOfSpeech() {}
          public void onPartialResults(Bundle b) {}
          public void onEvent(int i, Bundle b) {}
          public void onError(int error) { finish(null); }
          public void onResults(Bundle b) {
            ArrayList<String> values = b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
            finish(values != null && !values.isEmpty() ? values.get(0) : null);
          }
        });
        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "pt-BR");
        recognizer.startListening(intent);
      } catch (Exception e) { finish(null); }
    });
  }

  private void finish(String text) {
    PluginCall call = listening;
    listening = null;
    if (recognizer != null) { recognizer.destroy(); recognizer = null; }
    if (call == null) return;
    if (text == null) { call.reject("Reconhecimento local falhou."); return; }
    JSObject result = new JSObject();
    result.put("text", text);
    call.resolve(result);
  }


  // All engine lifecycle and state changes run on the UI thread. TTS callbacks
  // may arrive on binder threads, so they are dispatched back to that thread.
  private void withSpeech(PluginCall call, Consumer<PluginCall> action) {
    getActivity().runOnUiThread(() -> {
      if (speechReady && speech != null) { action.accept(call); return; }
      speechWaiters.add(call);
      speechActions.add(action);
      if (speechInitializing) return;
      speechInitializing = true;
      speech = new TextToSpeech(getContext().getApplicationContext(), status ->
        new Handler(Looper.getMainLooper()).post(() -> {
          speechInitializing = false;
          speechReady = status == TextToSpeech.SUCCESS && speech != null;
          if (speechReady) {
            speech.setOnUtteranceProgressListener(new UtteranceProgressListener() {
              public void onStart(String id) { dispatchSpeech(id, "started", false); }
              public void onDone(String id) { dispatchSpeech(id, "done", true); }
              public void onError(String id) { dispatchSpeech(id, "error", true); }
              public void onError(String id, int code) { dispatchSpeech(id, "error", true); }
              public void onStop(String id, boolean interrupted) { dispatchSpeech(id, "stopped", true); }
            });
          } else if (speech != null) {
            speech.shutdown();
            speech = null;
          }
          List<PluginCall> calls = new ArrayList<>(speechWaiters);
          List<Consumer<PluginCall>> actions = new ArrayList<>(speechActions);
          speechWaiters.clear();
          speechActions.clear();
          for (int i = 0; i < calls.size(); i++) {
            if (speechReady) actions.get(i).accept(calls.get(i));
            else calls.get(i).reject("Síntese local indisponível.");
          }
        }));
    });
  }

  private void dispatchSpeech(String id, String state, boolean terminal) {
    if (getActivity() == null) return;
    getActivity().runOnUiThread(() -> {
      if (id == null || !id.equals(speechToken) || speakingId == null) return;
      if ("started".equals(state)) {
        if (speechChunkIndex == 0) emitSpeech(speakingId, state);
        return;
      }
      if ("done".equals(state) && speechChunkIndex + 1 < speechChunks.size()) {
        speechChunkIndex++;
        if (speakChunk()) return;
        stateFailure();
        return;
      }
      if (terminal) {
        String finished = speakingId;
        speakingId = null;
        speechToken = null;
        speechChunks.clear();
        emitSpeech(finished, state);
      }
    });
  }

  private void stateFailure() {
    String failed = speakingId;
    speakingId = null;
    speechToken = null;
    speechChunks.clear();
    if (failed != null) emitSpeech(failed, "error");
  }

  private boolean speakChunk() {
    speechToken = UUID.randomUUID().toString();
    return speech.speak(speechChunks.get(speechChunkIndex), TextToSpeech.QUEUE_FLUSH, null, speechToken) == TextToSpeech.SUCCESS;
  }

  private List<String> splitSpeech(String text) {
    List<String> chunks = new ArrayList<>();
    int limit = Math.max(1, TextToSpeech.getMaxSpeechInputLength() - 1);
    int start = 0;
    while (start < text.length()) {
      int end = Math.min(start + limit, text.length());
      if (end < text.length()) {
        int boundary = text.lastIndexOf(' ', end - 1);
        if (boundary > start) end = boundary + 1;
        else if (Character.isHighSurrogate(text.charAt(end - 1))) end--;
      }
      chunks.add(text.substring(start, end));
      start = end;
    }
    return chunks;
  }

  private void emitSpeech(String id, String state) {
    JSObject event = new JSObject();
    event.put("utteranceId", id);
    event.put("state", state);
    notifyListeners("speechState", event);
  }

  private List<Voice> localVoices() {
    List<Voice> voices = new ArrayList<>();
    if (speech == null || speech.getVoices() == null) return voices;
    for (Voice v : speech.getVoices()) {
      if (v.getLocale() == null || !"pt".equals(v.getLocale().getLanguage())
          || !"BR".equalsIgnoreCase(v.getLocale().getCountry())
          || v.isNetworkConnectionRequired()
          || (v.getFeatures() != null && v.getFeatures().contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED))) continue;
      voices.add(v);
    }
    voices.sort(Comparator.comparing(Voice::getName));
    return voices;
  }

  private String storedVoice() {
    return getContext().getSharedPreferences(VOICE_PREFS, Context.MODE_PRIVATE).getString(VOICE_KEY, null);
  }

  private Voice chooseVoice(List<Voice> voices) {
    String selected = storedVoice();
    for (Voice v : voices) if (v.getName().equals(selected)) return v;
    return voices.isEmpty() ? null : voices.get(0);
  }

  @PluginMethod
  public void listVoices(PluginCall call) {
    withSpeech(call, c -> {
      List<Voice> voices = localVoices();
      JSArray array = new JSArray();
      for (Voice voice : voices) {
        JSObject item = new JSObject();
        item.put("name", voice.getName());
        item.put("language", voice.getLocale().toLanguageTag());
        item.put("quality", voice.getQuality());
        item.put("installed", true);
        item.put("networkRequired", false);
        array.put(item);
      }
      JSObject result = new JSObject();
      result.put("voices", array);
      Voice selected = chooseVoice(voices);
      if (selected != null) result.put("selectedVoice", selected.getName());
      c.resolve(result);
    });
  }

  @PluginMethod
  public void setVoice(PluginCall call) {
    withSpeech(call, c -> {
      String name = c.getString("name");
      for (Voice voice : localVoices()) {
        if (voice.getName().equals(name)) {
          getContext().getSharedPreferences(VOICE_PREFS, Context.MODE_PRIVATE).edit().putString(VOICE_KEY, name).apply();
          c.resolve();
          return;
        }
      }
      c.reject("Voz local indisponível.");
    });
  }

  private void stopSpeaking() {
    String previous = speakingId;
    speakingId = null;
    speechToken = null;
    speechChunks.clear();
    if (speech != null && speechReady) speech.stop();
    if (previous != null) emitSpeech(previous, "stopped");
  }

  @PluginMethod
  public void speak(PluginCall call) {
    long request = speechRequest.incrementAndGet();
    withSpeech(call, c -> {
      if (request != speechRequest.get()) { c.reject("Leitura cancelada."); return; }
      String text = c.getString("text", "").trim();
      if (text.isEmpty()) { c.reject("Texto vazio."); return; }
      Voice voice = chooseVoice(localVoices());
      if (voice == null || speech.setVoice(voice) != TextToSpeech.SUCCESS) {
        c.reject("Voz pt-BR local indisponível."); return;
      }
      stopSpeaking();
      String id = c.getString("utteranceId");
      if (id == null || id.isEmpty() || id.length() > 128) id = UUID.randomUUID().toString();
      speakingId = id;
      speechChunks = splitSpeech(text);
      speechChunkIndex = 0;
      if (!speakChunk()) {
        stateFailure();
        c.reject("Não foi possível iniciar a leitura."); return;
      }
      JSObject result = new JSObject();
      result.put("utteranceId", id);
      c.resolve(result);
    });
  }

  @PluginMethod
  public void stopSpeech(PluginCall call) {
    speechRequest.incrementAndGet();
    getActivity().runOnUiThread(() -> { stopSpeaking(); call.resolve(); });
  }

  @PluginMethod
  public void stop(PluginCall call) {
    speechRequest.incrementAndGet();
    getActivity().runOnUiThread(() -> {
      if (listening != null) finish(null);
      stopSpeaking();
      call.resolve();
    });
  }

  @Override
  protected void handleOnDestroy() {
    if (recognizer != null) { recognizer.destroy(); recognizer = null; }
    if (speech != null) { speech.stop(); speech.shutdown(); speech = null; }
    speechReady = false;
    super.handleOnDestroy();
  }
}
