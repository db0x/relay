package de.db0x.relay.chat

import android.app.Application
import android.content.Context
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import coil3.ImageLoader
import coil3.PlatformContext
import coil3.SingletonImageLoader
import coil3.network.okhttp.OkHttpNetworkFetcherFactory
import de.db0x.relay.chat.data.ChatRepo
import de.db0x.relay.chat.data.Store
import de.db0x.relay.chat.net.RelayApi
import de.db0x.relay.chat.push.Fcm
import de.db0x.relay.chat.push.Notifier

class RelayApp : Application(), SingletonImageLoader.Factory {
    lateinit var repo: ChatRepo
        private set

    override fun onCreate() {
        super.onCreate()
        val store = Store(this)
        val api = RelayApi(store)
        val notifier = Notifier(this).also { it.createChannel() }
        repo = ChatRepo(this, store, api, notifier)
        Fcm.init(this)
        if (store.signedIn) Fcm.register(repo::setFcmToken)

        // Vorn: verbunden und anwesend. Hinten: abwesend, bald getrennt — FCM uebernimmt.
        ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onStart(owner: LifecycleOwner) = repo.setForeground(true)
            override fun onStop(owner: LifecycleOwner) = repo.setForeground(false)
        })
    }

    /** Profilbilder ueber denselben Client: Relays Sitzungs-Cookie geht mit. */
    override fun newImageLoader(context: PlatformContext): ImageLoader =
        ImageLoader.Builder(context)
            .components { add(OkHttpNetworkFetcherFactory(callFactory = { repo.api.http })) }
            .build()

    companion object {
        fun repo(context: Context): ChatRepo = (context.applicationContext as RelayApp).repo
    }
}
