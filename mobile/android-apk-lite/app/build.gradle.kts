import groovy.json.JsonSlurper

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val versionFile = rootProject.file("../../version.json")
val parsedVersion: Map<*, *> = if (versionFile.exists()) {
    JsonSlurper().parse(versionFile) as Map<*, *>
} else {
    mapOf("version" to "4.0.0-OLEDPro", "versionCode" to 400)
}
val appVersionName = (parsedVersion["version"] as? String) ?: "4.0.0-OLEDPro"
val appVersionCode = (parsedVersion["versionCode"] as? Number)?.toInt() ?: 400

android {
    namespace = "com.musicflow.player"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.musicflow.player"
        minSdk = 24
        targetSdk = 35
        versionCode = appVersionCode
        versionName = appVersionName
    }

    buildFeatures {
        buildConfig = true
    }

    signingConfigs {
        create("release") {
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

val syncWebAssets by tasks.registering(Sync::class) {
    val publicSrc = rootProject.file("../../public")
    onlyIf { publicSrc.exists() }
    from(publicSrc) {
        exclude("MusicFlow.apk", "dist/**")
    }
    into(layout.projectDirectory.dir("src/main/assets/public"))
}

tasks.named("preBuild") {
    dependsOn(syncWebAssets)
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

    // Palette for dynamic dominant-color gradients
    implementation("androidx.palette:palette-ktx:1.0.0")

    // JVM unit tests
    testImplementation("junit:junit:4.13.2")
}
