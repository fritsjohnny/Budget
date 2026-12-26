#include <jni.h>
#include <algorithm>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <string>
#include <vector>

#ifdef BUDGET_LLAMA_ENABLED
#include "llama.h"
#include "mtmd.h"
#include "mtmd-helper.h"

namespace {
struct Engine {
    llama_model *model = nullptr;
    mtmd_context *vision = nullptr;
    std::string projector;
    bool gpu = false;
    ~Engine() {
        if (vision) mtmd_free(vision);
        if (model) llama_model_free(model);
    }
};
std::once_flag init_flag;
void quiet(ggml_log_level, const char *, void *) {}
std::string java_string(JNIEnv *env, jstring s) {
    if (!s) return {};
    const char *p = env->GetStringUTFChars(s, nullptr);
    if (!p) throw std::runtime_error("string");
    std::string result(p);
    env->ReleaseStringUTFChars(s, p);
    return result;
}
std::string format_prompt(Engine *engine, const std::string &prompt, bool image) {
    const std::string system = "Voce e Budget AI. Responda somente com o JSON solicitado. Nao execute acoes.";
    std::string user = image ? std::string(mtmd_default_marker()) + "\n" + prompt : prompt;
    char architecture[64] = {};
    llama_model_meta_val_str(engine->model, "general.architecture", architecture, sizeof(architecture));
    // Gemma 4 uses a different turn syntax from Gemma 3. The legacy
    // llama_chat_apply_template heuristic does not recognize it. This is the
    // plain system/user path of upstream's google-gemma-4-31B-it.jinja.
    if (std::string(architecture) == "gemma4") {
        return "<|turn>system\n" + system + "<turn|>\n<|turn>user\n" + user +
               "<turn|>\n<|turn>model\n<|channel>thought\n<channel|>";
    }
    llama_chat_message messages[] = {{"system", system.c_str()}, {"user", user.c_str()}};
    const char *tmpl = llama_model_chat_template(engine->model, nullptr);
    std::vector<char> buf((system.size() + user.size()) * 2 + 1024);
    int n = llama_chat_apply_template(tmpl, messages, 2, true, buf.data(), (int)buf.size());
    if (n < 0) {
        // Qwen uses ChatML. Fail for unknown templates instead of guessing.
        throw std::runtime_error("template");
    }
    if ((size_t)n > buf.size()) {
        buf.resize(n + 1);
        n = llama_chat_apply_template(tmpl, messages, 2, true, buf.data(), (int)buf.size());
    }
    if (n < 0 || (size_t)n > buf.size()) throw std::runtime_error("template");
    std::string result(buf.data(), n);
    // Upstream Qwen3.5-4B.jinja uses an empty think block when
    // enable_thinking is false, keeping structured output in the answer.
    if (std::string(architecture) == "qwen35" || std::string(architecture) == "qwen35moe") {
        result += "<think>\n\n</think>\n\n";
    }
    return result;
}
std::string generate(Engine *engine, const std::string &image, const std::string &prompt) {
    auto cp = llama_context_default_params();
    cp.n_ctx = 4096;
    cp.n_batch = 512;
    cp.n_ubatch = 256;
    cp.n_threads = cp.n_threads_batch = 4;
    cp.offload_kqv = engine->gpu;
    std::unique_ptr<llama_context, decltype(&llama_free)> ctx(llama_init_from_model(engine->model, cp), llama_free);
    if (!ctx) throw std::runtime_error("context");
    auto formatted = format_prompt(engine, prompt, !image.empty());
    llama_pos pos = 0;
    if (!image.empty()) {
        if (engine->projector.empty()) throw std::runtime_error("projector");
        if (!engine->vision) {
            auto vp = mtmd_context_params_default();
            vp.use_gpu = engine->gpu;
            vp.n_threads = 4;
            vp.print_timings = false;
            engine->vision = mtmd_init_from_file(engine->projector.c_str(), engine->model, vp);
        }
        if (!engine->vision || !mtmd_support_vision(engine->vision)) throw std::runtime_error("vision");
        auto bitmap_result = mtmd_helper_bitmap_init_from_file(engine->vision, image.c_str(), false, mtmd_helper_init_opt_default());
        std::unique_ptr<mtmd_bitmap, decltype(&mtmd_bitmap_free)> bitmap(bitmap_result.bitmap, mtmd_bitmap_free);
        if (!bitmap || bitmap_result.video_ctx) throw std::runtime_error("image");
        std::unique_ptr<mtmd_input_chunks, decltype(&mtmd_input_chunks_free)> chunks(mtmd_input_chunks_init(), mtmd_input_chunks_free);
        mtmd_input_text input = {formatted.data(), formatted.size(), true, true};
        const mtmd_bitmap *images[] = {bitmap.get()};
        if (!chunks || mtmd_tokenize(engine->vision, chunks.get(), &input, images, 1) != 0 ||
            mtmd_helper_get_n_tokens(chunks.get()) + 512 > cp.n_ctx ||
            mtmd_helper_eval_chunks(engine->vision, ctx.get(), chunks.get(), 0, 0, cp.n_batch, true, &pos) != 0)
            throw std::runtime_error("image evaluation");
    } else {
        const auto *vocab = llama_model_get_vocab(engine->model);
        int n = llama_tokenize(vocab, formatted.data(), (int)formatted.size(), nullptr, 0, true, true);
        if (n >= 0 || n == INT32_MIN || -n + 512 > (int)cp.n_ctx) throw std::runtime_error("tokens");
        std::vector<llama_token> tokens(-n);
        n = llama_tokenize(vocab, formatted.data(), (int)formatted.size(), tokens.data(), (int)tokens.size(), true, true);
        if (n <= 0) throw std::runtime_error("tokens");
        for (int i = 0; i < n; i += cp.n_batch) {
            int count = std::min((int)cp.n_batch, n - i);
            if (llama_decode(ctx.get(), llama_batch_get_one(tokens.data() + i, count)) != 0)
                throw std::runtime_error("prompt evaluation");
        }
        pos = n;
    }
    std::unique_ptr<llama_sampler, decltype(&llama_sampler_free)> sampler(llama_sampler_init_greedy(), llama_sampler_free);
    if (!sampler) throw std::runtime_error("sampler");
    const auto *vocab = llama_model_get_vocab(engine->model);
    std::string out;
    for (int i = 0; i < 512 && pos < (int)cp.n_ctx; ++i, ++pos) {
        llama_token token = llama_sampler_sample(sampler.get(), ctx.get(), -1);
        if (llama_vocab_is_eog(vocab, token)) break;
        char piece[256];
        int n = llama_token_to_piece(vocab, token, piece, sizeof(piece), 0, false);
        if (n < 0) throw std::runtime_error("piece");
        out.append(piece, n);
        if (llama_decode(ctx.get(), llama_batch_get_one(&token, 1)) != 0) throw std::runtime_error("decode");
    }
    return out;
}
}
#endif

static void fail(JNIEnv *env) {
    if (!env->ExceptionCheck()) env->ThrowNew(env->FindClass("java/lang/IllegalStateException"), "Local inference failed");
}

extern "C" JNIEXPORT jboolean JNICALL
Java_com_budget_app_BudgetLlamaNative_nativeAvailable(JNIEnv *, jobject) {
#ifdef BUDGET_LLAMA_ENABLED
    return JNI_TRUE;
#else
    return JNI_FALSE;
#endif
}

extern "C" JNIEXPORT jlong JNICALL
Java_com_budget_app_BudgetLlamaNative_nativeCreate(JNIEnv *env, jobject, jstring model, jstring projector, jboolean prefer_gpu) {
#ifdef BUDGET_LLAMA_ENABLED
    try {
        std::call_once(init_flag, [] {
            llama_log_set(quiet, nullptr);
            mtmd_helper_log_set(quiet, nullptr);
            llama_backend_init();
        });
        auto engine = std::make_unique<Engine>();
        auto path = java_string(env, model);
        engine->projector = java_string(env, projector);
        engine->gpu = prefer_gpu && llama_supports_gpu_offload();
        auto params = llama_model_default_params();
        params.n_gpu_layers = engine->gpu ? 99 : 0;
        engine->model = llama_model_load_from_file(path.c_str(), params);
        if (!engine->model) throw std::runtime_error("model");
        return reinterpret_cast<jlong>(engine.release());
    } catch (...) { fail(env); }
#else
    fail(env);
#endif
    return 0;
}

extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_budget_app_BudgetLlamaNative_nativeGenerate(JNIEnv *env, jobject, jlong handle, jstring image, jbyteArray prompt) {
#ifdef BUDGET_LLAMA_ENABLED
    try {
        if (!handle || !prompt) throw std::runtime_error("input");
        auto n = env->GetArrayLength(prompt);
        if (n < 1 || n > 65536) throw std::runtime_error("length");
        std::string text(n, '\0');
        env->GetByteArrayRegion(prompt, 0, n, reinterpret_cast<jbyte *>(text.data()));
        auto output = generate(reinterpret_cast<Engine *>(handle), java_string(env, image), text);
        auto result = env->NewByteArray((jsize)output.size());
        if (result) env->SetByteArrayRegion(result, 0, (jsize)output.size(), reinterpret_cast<const jbyte *>(output.data()));
        return result;
    } catch (...) { fail(env); }
#else
    fail(env);
#endif
    return nullptr;
}

extern "C" JNIEXPORT void JNICALL
Java_com_budget_app_BudgetLlamaNative_nativeClose(JNIEnv *, jobject, jlong handle) {
#ifdef BUDGET_LLAMA_ENABLED
    delete reinterpret_cast<Engine *>(handle);
#endif
}
