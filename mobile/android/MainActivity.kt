package dev.agenthub.mobile

import android.os.Bundle
import android.view.View
import androidx.activity.enableEdgeToEdge
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)

    // Older Android WebViews do not expose safe-area-inset-* to the page.
    // Fit both the picker and the hosted room inside the usable window.
    val content = findViewById<View>(android.R.id.content)
    val protectedArea = WindowInsetsCompat.Type.systemBars() or
      WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime()
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val safe = insets.getInsets(protectedArea)
      view.setPadding(safe.left, safe.top, safe.right, safe.bottom)
      // Continue dispatching changes, including keyboard dismissal, without
      // charging the same space twice on WebViews with CSS inset support.
      WindowInsetsCompat.Builder(insets).setInsets(protectedArea, Insets.NONE).build()
    }
    ViewCompat.requestApplyInsets(content)
  }
}
