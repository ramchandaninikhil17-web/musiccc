plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.musicflow.player"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.musicflow.player"
        minSdk = 24
        targetSdk = 34
        versionCode = 400
        versionName = "4.0.0-OLEDPro"
    }

    buildFeatures {
        buildConfig = true
    }

    signingConfigs {
        create("release") {
            // Secrets come from the environment only (KEYSTORE_PASSWORD, KEY_PASSWORD,
            // optional KEY_ALIAS). Without them the release build is simply unsigned
            // instead of failing with a placeholder password.
            val ksFile = file("../release-key.jks")
            val ksPass = System.getenv("KEYSTORE_PASSWORD")
            if (ksFile.exists() && !ksPass.isNullOrEmpty()) {
                storeFile = ksFile
                storePassword = ksPass
                keyAlias = System.getenv("KEY_ALIAS") ?: "musicflow"
                keyPassword = System.getenv("KEY_PASSWORD") ?: ksPass
            }
        }
    }

    buildTypes {
        debug {
            isMinifyEnabled = false
        }
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            signingConfig = signingConfigs.getByName("release").takeIf { it.storeFile != null }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
            excludes += "META-INF/DEPENDENCIES"
            excludes += "DebugProbesKt.bin"
        }
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.webkit:webkit:1.11.0")
    implementation("androidx.media:media:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.0")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.2")
    implementation("androidx.lifecycle:lifecycle-process:2.8.2")

    // Embedded HTTP server (serves web frontend + API on localhost)
    implementation("org.nanohttpd:nanohttpd:2.3.1")

    // OkHttp for YouTube API calls and audio stream proxying
    implementation("com.squareup.okhttp3:okhttp:4.12.0")

    // JSON parsing
    implementation("com.google.code.gson:gson:2.11.0")

    // AndroidX Media3 (ExoPlayer + MediaSessionService for production background playback & caching)
    implementation("androidx.media3:media3-exoplayer:1.3.1")
    implementation("androidx.media3:media3-session:1.3.1")
    implementation("androidx.media3:media3-ui:1.3.1")
    implementation("androidx.media3:media3-datasource-okhttp:1.3.1")

    // Palette for dynamic dominant-color gradients
    implementation("androidx.palette:palette-ktx:1.0.0")
}
