package expo.modules.paymentlistener

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.provider.Settings
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// The app's side of PaymentListenerService: whether Notification access is
// on, opening that setting, and the payments address the service sends to
// (none: it sends nothing).
class PaymentListenerModule : Module() {
  private val context: Context
    get() = requireNotNull(appContext.reactContext)

  override fun definition() = ModuleDefinition {
    Name("PaymentListener")

    Function("isEnabled") {
      val me = ComponentName(context, PaymentListenerService::class.java).flattenToString()
      Settings.Secure.getString(context.contentResolver, "enabled_notification_listeners")
        ?.split(":")?.contains(me) == true
    }

    Function("openSettings") {
      context.startActivity(
        Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      )
    }

    Function("setAddress") { url: String? ->
      prefs(context).edit().apply { if (url == null) remove(KEY) else putString(KEY, url) }.apply()
    }
  }

  companion object {
    private const val KEY = "address"
    private fun prefs(context: Context) = context.getSharedPreferences("fitrack_payments", Context.MODE_PRIVATE)
    fun address(context: Context): String? = prefs(context).getString(KEY, null)
  }
}
