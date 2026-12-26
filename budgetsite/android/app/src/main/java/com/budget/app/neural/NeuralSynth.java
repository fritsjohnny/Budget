package com.budget.app.neural;

import ai.onnxruntime.OrtEnvironment;
import java.io.File;
import java.util.Collections;

/** Android adapter for the upstream MIT-licensed Supertonic inference example. */
public final class NeuralSynth implements AutoCloseable {
  private final OrtEnvironment env = OrtEnvironment.getEnvironment();
  private final File root;
  private TextToSpeech tts;
  private Style style;
  private String selected;

  public NeuralSynth(File root) throws Exception {
    this.root = root;
    tts = Helper.loadTextToSpeech(new File(root, "onnx").getAbsolutePath(), false, env);
  }

  public void select(String voice) throws Exception {
    if (voice.equals(selected)) return;
    if (style != null) { style.close(); style = null; }
    style = Helper.loadVoiceStyle(Collections.singletonList(
      new File(root, "voice_styles/" + voice + ".json").getAbsolutePath()), false, env);
    selected = voice;
  }

  public float[] generate(String text) throws Exception {
    return tts.call(text, "pt", style, 8, 1.0f, 0.2f, env).wav;
  }

  public int sampleRate() { return tts.sampleRate; }

  @Override public void close() {
    try { if (style != null) style.close(); } catch (Exception ignored) {}
    try { if (tts != null) tts.close(); } catch (Exception ignored) {}
  }
}
