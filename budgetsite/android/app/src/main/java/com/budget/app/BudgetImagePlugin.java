package com.budget.app;

import android.app.Activity;
import android.content.Intent;
import android.content.Context;
import android.content.pm.ProviderInfo;
import android.content.pm.PackageManager;
import android.os.Process;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.ImageDecoder;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.pdf.PdfRenderer;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.text.TextRecognition;
import com.google.mlkit.vision.text.TextRecognizer;
import com.google.mlkit.vision.text.latin.TextRecognizerOptions;
import com.google.android.gms.tasks.Tasks;
import com.google.mlkit.vision.barcode.BarcodeScanning;
import com.google.mlkit.vision.barcode.BarcodeScanner;
import com.google.mlkit.vision.barcode.common.Barcode;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;

@CapacitorPlugin(name = "BudgetImage")
public class BudgetImagePlugin extends Plugin {
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private File image() { return new File(getContext().getCacheDir(), "assistant-image.png"); }
    @Override public void load() { image().delete(); }

    // A shared intent can be forged by another application. Never use this
    // app's own provider privileges to open a URI supplied by that intent.
    private static boolean readableExternalUri(Context context, Uri uri) {
        if (uri == null || !"content".equals(uri.getScheme()) || uri.getAuthority() == null ||
            uri.getAuthority().contains("@")) return false;
        ProviderInfo provider = context.getPackageManager().resolveContentProvider(uri.getAuthority(), 0);
        if (provider == null || provider.applicationInfo == null ||
            provider.applicationInfo.uid == Process.myUid()) return false;
        return context.checkUriPermission(uri, Process.myPid(), Process.myUid(),
            Intent.FLAG_GRANT_READ_URI_PERMISSION) == PackageManager.PERMISSION_GRANTED;
    }

    @PluginMethod public void select(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("image/*");
        startActivityForResult(call, intent, "imageSelected");
    }

    @PluginMethod public void document(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("application/pdf");
        try { startActivityForResult(call, intent, "documentSelected"); }
        catch (Exception e) { call.reject("Seletor de documentos indisponível."); }
    }

    @ActivityCallback private void documentSelected(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Uri uri = result.getData() == null ? null : result.getData().getData();
        if (result.getResultCode() != Activity.RESULT_OK || !readableExternalUri(getContext(), uri)) {
            call.reject("Seleção cancelada."); return;
        }
        worker.execute(() -> {
            TextRecognizer recognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS);
            try (android.os.ParcelFileDescriptor fd = getContext().getContentResolver().openFileDescriptor(uri, "r");
                 PdfRenderer pdf = new PdfRenderer(fd)) {
                image().delete();
                int pages = pdf.getPageCount();
                if (pages == 0) throw new IllegalArgumentException();
                StringBuilder text = new StringBuilder();
                for (int index = 0; index < Math.min(pages, 5); index++) {
                    try (PdfRenderer.Page page = pdf.openPage(index)) {
                        int width = Math.max(1, page.getWidth()), height = Math.max(1, page.getHeight());
                        float scale = Math.min(2f, 1600f / Math.max(width, height));
                        Bitmap bitmap = Bitmap.createBitmap(Math.max(1, (int)(width * scale)),
                            Math.max(1, (int)(height * scale)), Bitmap.Config.ARGB_8888);
                        try {
                            bitmap.eraseColor(Color.WHITE);
                            page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                            String pageText = Tasks.await(recognizer.process(InputImage.fromBitmap(bitmap, 0))).getText()
                                + scanCodes(bitmap);
                            if (index > 0) text.append("\n");
                            text.append(pageText);
                        } finally { bitmap.recycle(); }
                    }
                }
                JSObject response = new JSObject();
                response.put("text", text.toString());
                response.put("document", true);
                response.put("truncated", pages > 5);
                call.resolve(response);
            } catch (Exception e) { call.reject("Não foi possível ler o PDF localmente."); }
            finally { recognizer.close(); }
        });
    }

    @PluginMethod public void camera(PluginCall call) {
        Intent intent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
        try { startActivityForResult(call, intent, "cameraSelected"); }
        catch (Exception e) { call.reject("Câmera indisponível."); }
    }

    @ActivityCallback private void imageSelected(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Uri uri = result.getData() == null ? null : result.getData().getData();
        if (result.getResultCode() != Activity.RESULT_OK || uri == null) { call.reject("Seleção cancelada."); return; }
        readUri(call, uri);
    }

    @ActivityCallback private void cameraSelected(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Object value = result.getData() == null || result.getData().getExtras() == null ? null : result.getData().getExtras().get("data");
        if (result.getResultCode() != Activity.RESULT_OK || !(value instanceof Bitmap)) { call.reject("Captura cancelada."); return; }
        worker.execute(() -> process(call, (Bitmap) value));
    }

    @PluginMethod public void shared(PluginCall call) {
        Intent intent = getActivity().getIntent();
        if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction()) ||
            intent.getType() == null || !intent.getType().startsWith("image/")) {
            call.reject("Nenhuma imagem compartilhada."); return;
        }
        Uri uri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
        if (uri == null || !"content".equals(uri.getScheme())) { call.reject("Imagem inválida."); return; }
        intent.setAction(null);
        readUri(call, uri);
    }

    private void readUri(PluginCall call, Uri uri) {
        if (!readableExternalUri(getContext(), uri)) {
            call.reject("Acesso à imagem não autorizado."); return;
        }
        worker.execute(() -> {
            try {
                Bitmap bitmap;
                if (Build.VERSION.SDK_INT >= 28) {
                    bitmap = ImageDecoder.decodeBitmap(ImageDecoder.createSource(getContext().getContentResolver(), uri),
                        (decoder, info, source) -> {
                            int max = Math.max(info.getSize().getWidth(), info.getSize().getHeight());
                            if (max > 2048) decoder.setTargetSampleSize((max + 2047) / 2048);
                            decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
                        });
                } else {
                    BitmapFactory.Options bounds = new BitmapFactory.Options();
                    bounds.inJustDecodeBounds = true;
                    try (InputStream in = getContext().getContentResolver().openInputStream(uri)) { BitmapFactory.decodeStream(in, null, bounds); }
                    BitmapFactory.Options options = new BitmapFactory.Options();
                    options.inSampleSize = 1;
                    while (Math.max(bounds.outWidth, bounds.outHeight) / options.inSampleSize > 2048) options.inSampleSize *= 2;
                    try (InputStream in = getContext().getContentResolver().openInputStream(uri)) { bitmap = BitmapFactory.decodeStream(in, null, options); }
                }
                if (bitmap == null) throw new IllegalArgumentException();
                process(call, bitmap);
            } catch (Exception e) { image().delete(); call.reject("Não foi possível ler a imagem."); }
        });
    }

    private void process(PluginCall call, Bitmap bitmap) {
        TextRecognizer recognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS);
        try {
            try (FileOutputStream out = new FileOutputStream(image())) {
                if (!bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)) throw new IllegalStateException();
            }
            String text = Tasks.await(recognizer.process(InputImage.fromBitmap(bitmap, 0))).getText();
            JSObject response = new JSObject();
            response.put("text", text + scanCodes(bitmap));
            call.resolve(response);
        } catch (Exception e) { image().delete(); call.reject("OCR local indisponível."); }
        finally { recognizer.close(); bitmap.recycle(); }
    }

    private String scanCodes(Bitmap bitmap) {
        BarcodeScanner scanner = BarcodeScanning.getClient();
        try {
            StringBuilder result = new StringBuilder();
            for (Barcode code : Tasks.await(scanner.process(InputImage.fromBitmap(bitmap, 0)))) {
                String value = code.getRawValue();
                if (value != null && value.length() <= 1024 && result.length() < 3000)
                    result.append("\nCódigo lido, conferir: ").append(value);
            }
            return result.toString();
        } catch (Exception e) { return "\nLeitura de códigos indisponível."; }
        finally { scanner.close(); }
    }

    @PluginMethod public void clear(PluginCall call) {
        worker.execute(() -> { image().delete(); call.resolve(); });
    }
}
