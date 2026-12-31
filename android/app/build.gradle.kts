import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
    id("org.jetbrains.kotlin.plugin.serialization")
}

// Firebase ohne google-services-Plugin: die vier Werte aus app/google-services.json
// (so wie die Firebase-Konsole sie liefert) oder aus firebase.properties — beides
// nicht im Repo, siehe README. Fehlt beides, baut die App trotzdem, nur ohne Push.
val firebase = Properties().apply {
    rootProject.file("firebase.properties").takeIf { it.exists() }?.inputStream()?.use { load(it) }
    file("google-services.json").takeIf { it.exists() }?.let { f ->
        @Suppress("UNCHECKED_CAST")
        val g = groovy.json.JsonSlurper().parse(f) as Map<String, Any?>
        val project = g["project_info"] as Map<String, Any?>
        val client = (g["client"] as List<Map<String, Any?>>).first {
            ((it["client_info"] as Map<*, *>)["android_client_info"] as Map<*, *>)["package_name"] == "de.db0x.relay.chat"
        }
        setProperty("projectId", project["project_id"].toString())
        setProperty("senderId", project["project_number"].toString())
        setProperty("appId", (client["client_info"] as Map<*, *>)["mobilesdk_app_id"].toString())
        setProperty("apiKey", ((client["api_key"] as List<*>).first() as Map<*, *>)["current_key"].toString())
    }
}
fun fb(key: String) = "\"" + (firebase.getProperty(key) ?: "") + "\""

// Signatur fuer die Release-APK aus keystore.properties (nicht im Repo).
val signing = Properties().apply {
    rootProject.file("keystore.properties").takeIf { it.exists() }?.inputStream()?.use { load(it) }
}

android {
    namespace = "de.db0x.relay.chat"
    compileSdk {
        version = release(37) { minorApiLevel = 2 }
    }

    defaultConfig {
        applicationId = "de.db0x.relay.chat"
        minSdk = 35
        targetSdk = 37
        versionCode = 10
        versionName = "0.8.0"
        buildConfigField("String", "FCM_API_KEY", fb("apiKey"))
        buildConfigField("String", "FCM_APP_ID", fb("appId"))
        buildConfigField("String", "FCM_PROJECT_ID", fb("projectId"))
        buildConfigField("String", "FCM_SENDER_ID", fb("senderId"))
    }

    signingConfigs {
        if (signing.getProperty("storeFile") != null) {
            create("release") {
                storeFile = rootProject.file(signing.getProperty("storeFile"))
                storePassword = signing.getProperty("storePassword")
                keyAlias = signing.getProperty("keyAlias")
                keyPassword = signing.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfigs.findByName("release")?.let { signingConfig = it }
        }
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_21
        targetCompatibility = JavaVersion.VERSION_21
    }

    packaging {
        resources.excludes += setOf("META-INF/versions/9/OSGI-INF/MANIFEST.MF", "META-INF/DEPENDENCIES")
    }
}

kotlin {
    jvmToolchain(21)
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2026.12.00")
    implementation(composeBom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.compose.ui:ui-tooling-preview")
    debugImplementation("androidx.compose.ui:ui-tooling")

    implementation("androidx.core:core-ktx:1.20.0")
    implementation("androidx.activity:activity-compose:1.13.1")
    // Firebase zieht sonst Fragment 1.1 nach; Activity-Result-APIs brauchen >= 1.3
    implementation("androidx.fragment:fragment-ktx:1.8.9")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.11.1")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.11.1")
    implementation("androidx.lifecycle:lifecycle-process:2.11.1")
    implementation("androidx.work:work-runtime-ktx:2.12.0")

    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.11.0")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.13.0")
    implementation("com.squareup.okhttp3:okhttp:5.5.1")
    implementation("io.coil-kt.coil3:coil-compose:3.7.0")
    implementation("io.coil-kt.coil3:coil-network-okhttp:3.7.0")

    // X25519, ML-KEM-768, PBKDF2, HKDF — dieselben Bausteine wie im Browser
    implementation("org.bouncycastle:bcprov-jdk18on:1.87")

    implementation("com.google.firebase:firebase-messaging:26.0.3")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.13.0")
}
