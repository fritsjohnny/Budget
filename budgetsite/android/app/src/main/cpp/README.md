# Android llama.cpp runtime

The arm64-v8a JNI library uses llama.cpp revision `525dba5653262812d0a607e9ef1d81a9c74a2fee` (MIT). Gradle retrieves the source archive from the upstream GitHub repository and checks its SHA-256 before extraction. Models are not downloaded by the build. The license is packaged in `assets/llama-cpp-LICENSE.txt`.

Build with the Android SDK, NDK 28.2.13676358 and CMake 3.22.1. The first build needs network access to GitHub unless the verified source is already present in the build directory.

```powershell
cd budgetsite/android
.\gradlew.bat :app:externalNativeBuildDebug
.\gradlew.bat :app:assembleDebug
```

The full app build also requires current Angular assets and Capacitor sync. Other ABIs use a stub and report runtime unavailable. The current build enables CPU inference only. Vulkan requires a separate compatible Vulkan/shaderc toolchain and device validation; GPU offload is not enabled by this build.

The runtime loads a GGUF model and, for image input, the matching `mmproj.gguf` from the same private directory. It limits context to 4096 tokens and output to 512 tokens. Model/projector compatibility, memory use, latency, image quality and actual inference on the S24 must be verified on-device. JNI errors are returned as a local inference failure; no prompts or images are logged by the adapter.
