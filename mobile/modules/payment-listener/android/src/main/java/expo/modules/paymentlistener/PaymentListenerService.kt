package expo.modules.paymentlistener

import android.app.Notification
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

// Automatic transactions on the Play Store app: Android hands this service
// every notification once the user allows "Notification access" for Fi-Track.
// Only Google Wallet's (and Play services', which posted Wallet's purchase
// notifications on older versions) are looked at, only those that show an
// amount, and they're sent to the user's payments address, the same one an
// iPhone Shortcut uses (backend routes/auto.py). Nothing else leaves the phone.
class PaymentListenerService : NotificationListenerService() {
  override fun onNotificationPosted(sbn: StatusBarNotification) {
    if (sbn.packageName !in WALLET_PACKAGES) return
    val address = PaymentListenerModule.address(this) ?: return
    val extras = sbn.notification.extras
    val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString().orEmpty()
    val text = (extras.getCharSequence(Notification.EXTRA_BIG_TEXT) ?: extras.getCharSequence(Notification.EXTRA_TEXT))
      ?.toString().orEmpty()
    if (!AMOUNT.containsMatchIn("$title $text")) return
    val body = JSONObject().put("title", title).put("text", text).put("source", "android").toString()
    thread {
      try {
        val conn = URL(address).openConnection() as HttpURLConnection
        conn.requestMethod = "POST"
        conn.connectTimeout = 15_000
        conn.readTimeout = 60_000 // the free backend can take a while to wake
        conn.doOutput = true
        conn.setRequestProperty("Content-Type", "application/json")
        conn.outputStream.use { it.write(body.toByteArray()) }
        conn.responseCode
        conn.disconnect()
      } catch (_: Exception) {
        // ponytail: offline means this payment is missed; queue and retry if users miss many.
      }
    }
  }

  companion object {
    val WALLET_PACKAGES = setOf("com.google.android.apps.walletnfcrel", "com.google.android.gms")
    private val AMOUNT = Regex("""\d[\d.,\s]*[.,]\d{2}|\d+\s?(€|\$|£|лв|zł|lei)|(€|\$|£)\s?\d""")
  }
}
