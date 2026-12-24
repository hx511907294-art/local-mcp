plugins {
    id("com.android.application")
    id("dev.flutter.flutter-gradle-plugin")
}

val customAppIdSuffix = System.getenv("LMCP_FLUTTER_APP_ID_SUFFIX")?.trim().orEmpty()

android {
    namespace = "net.localmcp.mobile"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    signingConfigs {
        create("release") {
            val keystorePath = System.getenv("ANDROID_KEYSTORE_PATH")
            if (!keystorePath.isNullOrBlank()) {
                storeFile = file(keystorePath)
                storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD") ?: ""
                keyAlias = System.getenv("ANDROID_KEY_ALIAS") ?: "localmcp"
                keyPassword = System.getenv("ANDROID_KEY_PASSWORD") ?: ""
            }
        }
    }

    defaultConfig {
        applicationId = "net.localmcp.mobile"
        minSdk = 26
        targetSdk = flutter.targetSdkVersion
        versionCode = System.getenv("ANDROID_VERSION_CODE")?.toIntOrNull() ?: flutter.versionCode
        versionName = System.getenv("ANDROID_VERSION_NAME")?.takeIf { it.isNotBlank() } ?: flutter.versionName
        manifestPlaceholders["appLabel"] = if (customAppIdSuffix.isNotEmpty()) "LocalMCP Flutter" else "LocalMCP"
    }

    buildTypes {
        release {
            val releaseSigning = signingConfigs.getByName("release")
            signingConfig = if (releaseSigning.storeFile != null) {
                releaseSigning
            } else {
                signingConfigs.getByName("debug")
            }
            if (customAppIdSuffix.isNotEmpty()) {
                applicationIdSuffix = customAppIdSuffix
            }
        }
        debug {
            applicationIdSuffix = if (customAppIdSuffix.isNotEmpty()) customAppIdSuffix else ".flutter.debug"
        }
    }
}

dependencies {
    implementation("androidx.media3:media3-transformer:1.5.1")
    implementation("androidx.media3:media3-effect:1.5.1")
    implementation("androidx.media3:media3-common:1.5.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

flutter {
    source = "../.."
}
