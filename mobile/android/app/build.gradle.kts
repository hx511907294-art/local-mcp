plugins {
    id("com.android.application")
    id("dev.flutter.flutter-gradle-plugin")
}

val customAppIdSuffix = System.getenv("LMCP_FLUTTER_APP_ID_SUFFIX")?.trim().orEmpty()

val syncSharedAndroidNative by tasks.registering(Sync::class) {
    from(file("../../../android/app/src/main/java"))
    exclude(
        "net/localmcp/mobile/MainActivity.kt",
        "net/localmcp/mobile/MobileBridge.kt",
        "net/localmcp/mobile/WebViewMediaPolicy.kt",
    )
    into(layout.buildDirectory.dir("generated/sharedAndroidJava"))
}

android {
    namespace = "net.localmcp.mobile"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

    buildFeatures {
        resValues = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    sourceSets {
        getByName("main") {
            java.directories.add(
                layout.buildDirectory.dir("generated/sharedAndroidJava").get().asFile.absolutePath,
            )
            res.directories.add(file("../../../android/app/src/main/res").absolutePath)
            jniLibs.directories.add(file("../../../android/app/src/main/jniLibs").absolutePath)
        }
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
        val updateChannel = (System.getenv("ANDROID_UPDATE_CHANNEL") ?: "preview")
            .trim()
            .lowercase()
            .let { if (it == "stable") "stable" else "preview" }
        resValue("string", "app_update_channel", updateChannel)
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
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "../../../android/app/proguard-rules.pro",
            )
            if (customAppIdSuffix.isNotEmpty()) {
                applicationIdSuffix = customAppIdSuffix
            }
        }
        debug {
            applicationIdSuffix = if (customAppIdSuffix.isNotEmpty()) customAppIdSuffix else ".flutter.debug"
        }
    }

    packaging {
        jniLibs {
            // Extract bundled Go sidecars to nativeLibraryDir with execute bit (Android 10+ W^X compliant).
            useLegacyPackaging = true
        }
        resources {
            excludes += setOf(
                "META-INF/*.kotlin_module",
                "META-INF/AL2.0",
                "META-INF/LGPL2.1",
                "META-INF/DEPENDENCIES",
                "DebugProbesKt.bin",
            )
        }
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("com.google.zxing:core:3.5.3")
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

tasks.matching {
    it.name == "preBuild" || it.name.endsWith("Kotlin") || it.name.endsWith("JavaWithJavac")
}.configureEach {
    dependsOn(syncSharedAndroidNative)
}

flutter {
    source = "../.."
}
