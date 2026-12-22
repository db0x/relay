package de.db0x.relay.chat.data

// Die App aktualisiert sich aus Relay (backend/routes/androidapp.js): APK mit
// der eigenen Sitzung laden, ansehen, Androids Installer uebergeben. Der fragt
// den Nutzer und nimmt nur eine APK mit derselben Signatur an.

import android.content.Context
import android.content.Intent
import androidx.core.content.FileProvider
import de.db0x.relay.chat.BuildConfig
import de.db0x.relay.chat.net.RelayApi
import java.io.File
import java.io.IOException

class Updater(private val context: Context, private val api: RelayApi) {
    private val file = File(context.cacheDir, "update/circle.apk")

    /** Beim Start: die APK, mit der gerade aktualisiert wurde, wird nicht mehr gebraucht. */
    fun cleanUp() { if (file.exists() && !usable(file, BuildConfig.VERSION_CODE + 1)) file.delete() }

    /** Laedt die APK (sofern sie nicht schon da ist). [code]: so neu muss sie mindestens sein. */
    suspend fun fetch(code: Int, progress: (Int) -> Unit): File {
        if (usable(file, code)) return file
        file.parentFile!!.mkdirs()
        val part = File(file.path + ".part")
        try {
            api.downloadApp(part, progress)
            if (!usable(part, code)) throw IOException("APK unbrauchbar")
            if (!part.renameTo(file)) throw IOException("APK nicht abgelegt")
        } finally {
            part.delete()
        }
        return file
    }

    /** Ist das vollstaendig, diese App und neu genug? */
    private fun usable(f: File, code: Int): Boolean {
        val info = f.takeIf { it.exists() }?.let { context.packageManager.getPackageArchiveInfo(it.path, 0) } ?: return false
        return info.packageName == context.packageName && info.longVersionCode >= code
    }

    companion object {
        fun installIntent(context: Context, apk: File): Intent = Intent(Intent.ACTION_VIEW)
            .setDataAndType(FileProvider.getUriForFile(context, "${context.packageName}.update", apk), "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
}
