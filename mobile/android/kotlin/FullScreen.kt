package dev.formicaria.notes

import android.app.Activity
import android.content.pm.ActivityInfo
import android.graphics.Color
import android.net.Uri
import android.os.Message
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.ConsoleMessage
import android.webkit.GeolocationPermissions
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebView
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat

/// **A video's full screen** (`decisions.md` 2026-12-19). Android's WebView draws no full screen of its
/// own: it hands the app a view to put over everything, and an app that does not take it has told every
/// page that full screen is not to be had, so the button in the player did nothing.
///
/// The view goes over the whole window, the phone's bars step aside (a swipe from the edge shows them
/// for a moment), the screen stays on, and a wide video turns the phone on its side, as players do.
/// Back, the player's own button, or its page closing ends it.
class FullScreen(private val activity: Activity) {
  private var view: View? = null
  private var done: WebChromeClient.CustomViewCallback? = null
  private var orientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED

  /// The web view whose page is full screen, or null.
  var page: WebView? = null
    private set

  private val bars get() = WindowCompat.getInsetsController(activity.window, activity.window.decorView)

  fun enter(from: WebView, v: View, callback: WebChromeClient.CustomViewCallback) {
    if (view != null) return callback.onCustomViewHidden()
    view = v
    done = callback
    page = from
    orientation = activity.requestedOrientation
    v.setBackgroundColor(Color.BLACK)
    (activity.window.decorView as ViewGroup).addView(
      v, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
    )
    v.requestFocus()
    activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    bars.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
    bars.hide(WindowInsetsCompat.Type.systemBars())
    turn(from, v, 10)
  }

  /// Wide: the phone on its side. Tall, or no video (a map, a game): as it is held. The page says it is
  /// full screen a moment after Android does, so it is asked until then.
  private fun turn(from: WebView, v: View, tries: Int) {
    from.evaluateJavascript(SHAPE) { got ->
      if (view !== v) return@evaluateJavascript
      when (got?.trim('"')) {
        "wide" -> activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        "wait" -> if (tries > 0) v.postDelayed({ if (view === v) turn(from, v, tries - 1) }, 100)
      }
    }
  }

  /// Ends it, if there is one: true when there was.
  fun leave(): Boolean {
    val v = view ?: return false
    val callback = done
    view = null
    done = null
    page = null
    (v.parent as? ViewGroup)?.removeView(v)
    activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    activity.requestedOrientation = orientation
    bars.show(WindowInsetsCompat.Type.systemBars())
    // Tells the page, which answers with `onHideCustomView`: nothing is left to do by then.
    callback?.onCustomViewHidden()
    return true
  }

  private companion object {
    /// A player inside a frame of another site cannot be looked into; it is taken for a wide video.
    const val SHAPE = """(()=>{const f=document.fullscreenElement;if(!f)return 'wait';
      const find=(r)=>{const v=r.querySelector('video');if(v)return v;
        for(const e of r.querySelectorAll('*'))if(e.shadowRoot){const w=find(e.shadowRoot);if(w)return w}return null};
      const v=f.tagName==='VIDEO'?f:(f.shadowRoot&&find(f.shadowRoot))||find(f);
      if(!v)return f.tagName==='IFRAME'||f.querySelector('iframe')?'wide':'';
      return v.videoWidth&&v.videoWidth<=v.videoHeight?'tall':'wide'})()"""
  }
}

/// **The app's own view, with full screen** (its Videos, and a video in a note). The framework's client
/// (`RustWebChromeClient`, generated at each build, so not to be edited) refuses it; everything else is
/// still the framework's: questions, the file chooser, the camera, the microphone.
class AppChrome(private val rest: WebChromeClient, private val full: FullScreen, private val view: WebView) : WebChromeClient() {
  override fun onShowCustomView(v: View, callback: CustomViewCallback) = full.enter(view, v, callback)
  override fun onHideCustomView() { full.leave() }

  override fun onPermissionRequest(request: PermissionRequest) = rest.onPermissionRequest(request)
  override fun onPermissionRequestCanceled(request: PermissionRequest) = rest.onPermissionRequestCanceled(request)
  override fun onJsAlert(v: WebView, url: String, message: String, result: JsResult) = rest.onJsAlert(v, url, message, result)
  override fun onJsConfirm(v: WebView, url: String, message: String, result: JsResult) = rest.onJsConfirm(v, url, message, result)
  override fun onJsPrompt(v: WebView, url: String, message: String, value: String, result: JsPromptResult) =
    rest.onJsPrompt(v, url, message, value, result)
  override fun onGeolocationPermissionsShowPrompt(origin: String, callback: GeolocationPermissions.Callback) =
    rest.onGeolocationPermissionsShowPrompt(origin, callback)
  override fun onGeolocationPermissionsHidePrompt() = rest.onGeolocationPermissionsHidePrompt()
  override fun onShowFileChooser(v: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams) =
    rest.onShowFileChooser(v, callback, params)
  override fun onConsoleMessage(message: ConsoleMessage) = rest.onConsoleMessage(message)
  override fun onReceivedTitle(v: WebView, title: String) = rest.onReceivedTitle(v, title)
  override fun onProgressChanged(v: WebView, progress: Int) = rest.onProgressChanged(v, progress)
  override fun onCreateWindow(v: WebView, dialog: Boolean, gesture: Boolean, result: Message) =
    rest.onCreateWindow(v, dialog, gesture, result)
  override fun onCloseWindow(v: WebView) = rest.onCloseWindow(v)
}
