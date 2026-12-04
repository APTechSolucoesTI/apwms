package br.com.aptechinfo.wms.coletor;

import android.app.Activity;
import android.graphics.Color;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.CookieManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.SslErrorHandler;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.window.OnBackInvokedDispatcher;

public final class CollectorActivity extends Activity {
    private WebView collector;
    private FrameLayout root;
    private ProgressBar loading;
    private LinearLayout errorPanel;
    private TextView errorMessage;
    private String retryUrl = CollectorNavigation.entryUrl();

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        root = new FrameLayout(this);
        root.setBackgroundColor(Color.rgb(247, 248, 250));
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            root.setOnApplyWindowInsetsListener((view, insets) -> {
                var padding = insets.getInsets(WindowInsets.Type.systemBars()
                    | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(padding.left, padding.top, padding.right, padding.bottom);
                return insets;
            });
        }
        setContentView(root);
        buildCollector();
        buildFeedback();
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::navigateBack);
        }
        if (state == null || collector.restoreState(state) == null) collector.loadUrl(retryUrl);
    }

    private void buildCollector() {
        collector = new WebView(this);
        root.addView(collector, 0, new FrameLayout.LayoutParams(-1, -1));
        WebSettings settings = collector.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setUserAgentString(settings.getUserAgentString() + " APWmsCollector/1.0");
        if (Build.VERSION.SDK_INT >= 26) settings.setSafeBrowsingEnabled(true);
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(collector, false);
        collector.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return request.isForMainFrame() && redirectIfNeeded(view, request.getUrl().toString());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return redirectIfNeeded(view, url);
            }

            @Override
            public void doUpdateVisitedHistory(WebView view, String url, boolean reload) {
                // TanStack Router also uses history.pushState after signing in.
                if (!redirectIfNeeded(view, url)) retryUrl = url;
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                if (redirectIfNeeded(view, url)) return;
                retryUrl = url;
                loading.setVisibility(View.VISIBLE);
                errorPanel.setVisibility(View.GONE);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                loading.setVisibility(View.GONE);
                CookieManager.getInstance().flush();
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) showError(R.string.connection_error);
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
                if (request.isForMainFrame()) showError(R.string.connection_error);
            }

            @Override
            public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                handler.cancel();
                if (CollectorNavigation.resolve(error.getUrl()) != null) showError(R.string.secure_connection_error);
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                root.removeView(view);
                view.destroy();
                collector = null;
                showError(R.string.connection_error);
                return true;
            }
        });
    }

    private boolean redirectIfNeeded(WebView view, String url) {
        String destination = CollectorNavigation.resolve(url);
        if (destination == null) return true;
        if (destination.equals(url)) return false;
        view.post(() -> {
            if (view == collector && !destination.equals(view.getUrl())) view.loadUrl(destination);
        });
        return true;
    }

    private void buildFeedback() {
        loading = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        loading.setIndeterminate(true);
        loading.setVisibility(View.GONE);
        root.addView(loading, new FrameLayout.LayoutParams(-1, dp(4), Gravity.TOP));

        errorPanel = new LinearLayout(this);
        errorPanel.setOrientation(LinearLayout.VERTICAL);
        errorPanel.setGravity(Gravity.CENTER);
        errorPanel.setPadding(dp(24), dp(24), dp(24), dp(24));
        errorPanel.setBackgroundColor(Color.rgb(247, 248, 250));
        errorPanel.setVisibility(View.GONE);
        errorMessage = new TextView(this);
        errorMessage.setGravity(Gravity.CENTER);
        errorMessage.setTextSize(16);
        errorMessage.setTextColor(Color.rgb(17, 24, 39));
        errorMessage.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_ASSERTIVE);
        errorPanel.addView(errorMessage);
        Button retry = new Button(this);
        retry.setText(R.string.retry);
        retry.setMinHeight(dp(48));
        LinearLayout.LayoutParams button = new LinearLayout.LayoutParams(-2, -2);
        button.topMargin = dp(16);
        errorPanel.addView(retry, button);
        retry.setOnClickListener(view -> {
            if (collector == null) buildCollector();
            collector.loadUrl(retryUrl);
        });
        root.addView(errorPanel, new FrameLayout.LayoutParams(-1, -1));
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private void showError(int message) {
        loading.setVisibility(View.GONE);
        errorMessage.setText(message);
        errorPanel.setVisibility(View.VISIBLE);
    }

    @Override
    public void onBackPressed() {
        navigateBack();
    }

    private void navigateBack() {
        if (collector == null || !collector.canGoBack() || retryUrl.equals(CollectorNavigation.entryUrl())) {
            finish();
            return;
        }
        collector.goBack();
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        if (collector != null) collector.saveState(state);
    }

    @Override
    protected void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();
        if (collector != null) collector.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (collector != null) collector.onResume();
    }

    @Override
    protected void onDestroy() {
        if (collector != null) {
            root.removeView(collector);
            collector.destroy();
        }
        super.onDestroy();
    }
}
